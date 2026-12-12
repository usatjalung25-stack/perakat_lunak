import React, { useEffect, useState } from 'react';
import { Clock, FileUp, Plus, Sparkles, Trash2 } from 'lucide-react';
import { apiRequest, clearDraft, readDraft, readFileAsBase64, writeDraft } from '../api/client.ts';
import { formatSchoolYmd } from '../shared/domain.ts';
import type { Classroom, PretestQuestion } from '../shared/types.ts';

interface BuilderDraft {
  taskType: 'tugas' | 'pretest';
  title: string;
  subject: string;
  classId: string;
  description: string;
  deadline: string;
  durationMinutes: string;
  questions: PretestQuestion[];
}

interface PretestBuilderPanelProps {
  classes: Classroom[];
  roleLabel: string;
  onCreated: (message: string) => Promise<void>;
  onError: (message: string) => void;
}

export function PretestBuilderPanel({
  classes,
  roleLabel,
  onCreated,
  onError,
}: PretestBuilderPanelProps) {
  const draftKey = `task_builder_${roleLabel.toLowerCase().replace(/[^a-z0-9]/g, '_')}`;
  const initialDraft = readDraft<BuilderDraft>(draftKey);

  const [taskType, setTaskType] = useState<'tugas' | 'pretest'>(initialDraft?.taskType ?? 'pretest');
  const [title, setTitle] = useState(initialDraft?.title ?? '');
  const [subject, setSubject] = useState(initialDraft?.subject ?? '');
  const [classId, setClassId] = useState(initialDraft?.classId ?? 'ALL');
  const [description, setDescription] = useState(initialDraft?.description ?? '');
  const [deadline, setDeadline] = useState(initialDraft?.deadline ?? `${formatSchoolYmd()}T23:59`);
  const [durationMinutes, setDurationMinutes] = useState(initialDraft?.durationMinutes ?? '15');
  const [questions, setQuestions] = useState<PretestQuestion[]>(
    initialDraft?.questions && initialDraft.questions.length > 0
      ? initialDraft.questions
      : [{ id: 'q1', prompt: '', options: ['', '', '', ''], correctIndex: 0 }],
  );

  // Material file -> AI question generation state
  const [materialFile, setMaterialFile] = useState<{
    name: string;
    mimeType: string;
    base64: string;
  } | null>(null);
  const [materialUploadProgress, setMaterialUploadProgress] = useState(0);
  const [questionCount, setQuestionCount] = useState('5');
  const [generating, setGenerating] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const hasContent =
      Boolean(title.trim()) ||
      Boolean(subject.trim()) ||
      Boolean(description.trim()) ||
      questions.some((q) => Boolean(q.prompt.trim()));
    if (!hasContent) {
      clearDraft(draftKey);
      return;
    }
    writeDraft<BuilderDraft>(draftKey, {
      taskType,
      title,
      subject,
      classId,
      description,
      deadline,
      durationMinutes,
      questions,
    });
  }, [draftKey, taskType, title, subject, classId, description, deadline, durationMinutes, questions]);

  async function handleSelectMaterialFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) {
      setMaterialFile(null);
      setMaterialUploadProgress(0);
      return;
    }
    try {
      setMaterialUploadProgress(5);
      const loaded = await readFileAsBase64(file, 4 * 1024 * 1024, {
        allowedExtensions: ['.pdf', '.txt', '.md', '.csv', '.docx', '.png', '.jpg', '.jpeg', '.webp'],
        onProgress: (pct) => setMaterialUploadProgress(pct),
      });
      setMaterialFile(loaded);
    } catch (err) {
      setMaterialUploadProgress(0);
      onError(err instanceof Error ? err.message : 'Gagal membaca file materi.');
    }
  }

  async function handleGenerateFromMaterial() {
    if (!materialFile) {
      onError('Pilih file materi (PDF, TXT, MD, DOCX, atau gambar) terlebih dahulu.');
      return;
    }
    setGenerating(true);
    onError('');
    try {
      const res = await apiRequest<{
        titleSuggestion?: string;
        descriptionSuggestion?: string;
        questions: PretestQuestion[];
      }>('/api/teacher/pretests/generate-from-file', {
        method: 'POST',
        body: JSON.stringify({
          fileName: materialFile.name,
          mimeType: materialFile.mimeType,
          fileBase64: materialFile.base64,
          questionCount: Number(questionCount) || 5,
          subject,
        }),
      });
      setQuestions(res.questions);
      if (!title.trim() && res.titleSuggestion) {
        setTitle(res.titleSuggestion);
      }
      if (!description.trim() && res.descriptionSuggestion) {
        setDescription(res.descriptionSuggestion);
      }
      await onCreated(
        `Berhasil membuat ${res.questions.length} soal pilihan ganda otomatis dari materi "${materialFile.name}". Silakan tinjau sebelum dipublikasikan.`,
      );
    } catch (err) {
      onError(
        err instanceof Error
          ? err.message
          : 'Gagal membuat soal otomatis dari file materi.',
      );
    } finally {
      setGenerating(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      await apiRequest('/api/tasks', {
        method: 'POST',
        body: JSON.stringify({
          type: taskType,
          title,
          subject,
          classId,
          description,
          deadline,
          durationMinutes: taskType === 'pretest' ? Number(durationMinutes) || 15 : undefined,
          sourceMaterialName: taskType === 'pretest' ? materialFile?.name : undefined,
          questions: taskType === 'pretest' ? questions : undefined,
        }),
      });

      clearDraft(draftKey);
      setTitle('');
      setSubject('');
      setDescription('');
      setMaterialFile(null);
      setMaterialUploadProgress(0);
      setQuestions([{ id: 'q1', prompt: '', options: ['', '', '', ''], correctIndex: 0 }]);

      await onCreated(
        taskType === 'pretest'
          ? `Pre-test (timer ${durationMinutes} menit & deteksi keluar aplikasi) berhasil diterbitkan ke siswa.`
          : 'Tugas unggah berkas baru berhasil dikirim ke siswa.',
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Gagal menyimpan tugas / pre-test.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="bg-white border border-slate-200 rounded-lg p-6">
      <div className="flex flex-wrap items-center justify-between gap-4 pb-4 mb-5 border-b border-slate-200">
        <div>
          <h2 className="font-display font-semibold text-base text-slate-900">
            Buat Pre-test (Upload Materi Otomatis / Manual) atau Kirim Tugas
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            {roleLabel} dapat mengunggah file materi untuk dijadikan soal pilihan ganda otomatis lengkap dengan timer &amp; alarm pengawas keluar aplikasi.
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md">
          <button
            type="button"
            onClick={() => setTaskType('pretest')}
            className={`px-3 py-1.5 text-xs font-semibold rounded transition-colors ${
              taskType === 'pretest' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Buat Pre-test (Soal + Timer)
          </button>
          <button
            type="button"
            onClick={() => setTaskType('tugas')}
            className={`px-3 py-1.5 text-xs font-semibold rounded transition-colors ${
              taskType === 'tugas' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Kirim Tugas (Upload Berkas)
          </button>
        </div>
      </div>

      {taskType === 'pretest' && (
        <div className="mb-6 p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
                <Sparkles className="w-4 h-4 text-[var(--brand-primary,#0F2A4A)]" aria-hidden="true" />
                <span>Otomatis Buat Soal dari File Materi</span>
              </div>
              <p className="text-xs text-slate-600 mt-0.5">
                Unggah modul materi (PDF, TXT, MD, CSV, DOCX, atau gambar catatan) untuk diubah langsung menjadi soal pilihan ganda.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
            <div className="md:col-span-6">
              <label htmlFor="material-upload" className="block text-xs font-semibold text-slate-700 mb-1">
                File Materi Pembelajaran (maks 4 MB)
              </label>
              <input
                id="material-upload"
                type="file"
                accept=".pdf,.txt,.md,.csv,.docx,.png,.jpg,.jpeg,.webp"
                onChange={handleSelectMaterialFile}
                className="w-full text-xs text-slate-600 bg-white border border-slate-300 rounded-md p-1.5 file:mr-3 file:py-1 file:px-2.5 file:rounded file:border file:border-slate-300 file:bg-slate-100 file:text-xs file:font-semibold"
              />
            </div>

            <div className="md:col-span-2">
              <label htmlFor="material-qcount" className="block text-xs font-semibold text-slate-700 mb-1">
                Jumlah Soal
              </label>
              <input
                id="material-qcount"
                type="number"
                min={1}
                max={20}
                value={questionCount}
                onChange={(e) => setQuestionCount(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md bg-white"
              />
            </div>

            <div className="md:col-span-4">
              <button
                type="button"
                disabled={generating || !materialFile}
                onClick={handleGenerateFromMaterial}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 bg-[var(--brand-primary,#0F2A4A)] hover:opacity-90 text-white text-xs font-semibold rounded-md disabled:opacity-50"
              >
                <FileUp className="w-4 h-4" aria-hidden="true" />
                <span>{generating ? 'Memproses Materi...' : 'Jadikan Soal Otomatis'}</span>
              </button>
            </div>
          </div>

          {materialUploadProgress > 0 && (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px] text-slate-600 font-mono">
                <span>Progres pembacaan berkas materi</span>
                <span>{materialUploadProgress}%</span>
              </div>
              <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
                <div
                  className="h-full bg-[var(--brand-primary,#0F2A4A)] transition-all duration-200"
                  style={{ width: `${materialUploadProgress}%` }}
                />
              </div>
            </div>
          )}

          {materialFile && (
            <div className="text-xs text-emerald-800">
              Materi terpilih: <strong className="font-mono">{materialFile.name}</strong>
            </div>
          )}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
          <div className={taskType === 'pretest' ? 'md:col-span-4' : 'md:col-span-4'}>
            <label htmlFor="pb-title" className="block text-xs font-semibold text-slate-700 mb-1.5">
              {taskType === 'pretest' ? 'Judul Pre-test' : 'Judul Tugas'}
            </label>
            <input
              id="pb-title"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={taskType === 'pretest' ? 'Misal: Pre-test Basis Data Relasional' : 'Misal: Tugas Makalah Jaringan'}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              required
            />
          </div>

          <div className="md:col-span-3">
            <label htmlFor="pb-subject" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Mata Pelajaran
            </label>
            <input
              id="pb-subject"
              type="text"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="Misal: Pemrograman Web"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              required
            />
          </div>

          <div className="md:col-span-2">
            <label htmlFor="pb-class" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Target Kelas
            </label>
            <select
              id="pb-class"
              value={classId}
              onChange={(e) => setClassId(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
            >
              <option value="ALL">Semua Kelas</option>
              {classes.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </div>

          <div className={taskType === 'pretest' ? 'md:col-span-2' : 'md:col-span-3'}>
            <label htmlFor="pb-deadline" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Tenggat Pengumpulan
            </label>
            <input
              id="pb-deadline"
              type="datetime-local"
              value={deadline}
              onChange={(e) => setDeadline(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
              required
            />
          </div>

          {taskType === 'pretest' && (
            <div className="md:col-span-1">
              <label htmlFor="pb-duration" className="block text-xs font-semibold text-slate-700 mb-1.5 whitespace-nowrap">
                Durasi (Mnt)
              </label>
              <input
                id="pb-duration"
                type="number"
                min={1}
                max={180}
                value={durationMinutes}
                onChange={(e) => setDurationMinutes(e.target.value)}
                className="w-full px-2.5 py-2 text-sm font-mono border border-slate-300 rounded-md"
                required
              />
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex-1 min-w-[260px]">
            <label htmlFor="pb-desc" className="block text-xs font-semibold text-slate-700 mb-1.5">
              Deskripsi / Instruksi Pengerjaan
            </label>
            <textarea
              id="pb-desc"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Tuliskan arahan pengerjaan..."
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
            />
          </div>
          {taskType === 'pretest' && (
            <div className="px-3.5 py-2.5 rounded-md bg-amber-50 border border-amber-200 text-xs text-amber-900 max-w-xs">
              <div className="font-semibold flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Timer &amp; Pengawas Aktif ({durationMinutes || 15} menit)</span>
              </div>
              <p className="mt-0.5 text-[11px] leading-snug">
                Saat siswa berpindah tab atau keluar aplikasi, alarm suara nyaring berbunyi otomatis &amp; pelanggaran tercatat ke Guru.
              </p>
            </div>
          )}
        </div>

        {taskType === 'pretest' && (
          <div className="space-y-3 pt-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-700">
                Daftar Soal Pilihan Ganda ({questions.length} soal)
              </span>
              <button
                type="button"
                onClick={() =>
                  setQuestions([
                    ...questions,
                    {
                      id: `q${questions.length + 1}`,
                      prompt: '',
                      options: ['', '', '', ''],
                      correctIndex: 0,
                    },
                  ])
                }
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold border border-slate-300 rounded hover:bg-slate-50"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Tambah Soal Manual</span>
              </button>
            </div>

            {questions.map((q, qIdx) => (
              <div key={q.id} className="p-4 rounded-md bg-slate-50 border border-slate-200 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-700">Soal {qIdx + 1}</span>
                  {questions.length > 1 && (
                    <button
                      type="button"
                      aria-label={`Hapus soal ${qIdx + 1}`}
                      onClick={() => setQuestions(questions.filter((_, i) => i !== qIdx))}
                      className="text-xs text-red-600 hover:underline inline-flex items-center gap-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Hapus</span>
                    </button>
                  )}
                </div>
                <input
                  type="text"
                  placeholder={`Pertanyaan soal ${qIdx + 1}...`}
                  aria-label={`Pertanyaan soal ${qIdx + 1}`}
                  value={q.prompt}
                  onChange={(e) => {
                    const next = [...questions];
                    next[qIdx] = { ...q, prompt: e.target.value };
                    setQuestions(next);
                  }}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                  required
                />
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {q.options.map((opt, oIdx) => (
                    <div key={oIdx} className="flex items-center gap-2">
                      <input
                        type="radio"
                        name={`pb-correct-${qIdx}`}
                        aria-label={`Kunci jawaban soal ${qIdx + 1} opsi ${oIdx + 1}`}
                        checked={q.correctIndex === oIdx}
                        onChange={() => {
                          const next = [...questions];
                          next[qIdx] = { ...q, correctIndex: oIdx };
                          setQuestions(next);
                        }}
                      />
                      <input
                        type="text"
                        placeholder={`Pilihan ${String.fromCharCode(65 + oIdx)}`}
                        aria-label={`Pilihan ${String.fromCharCode(65 + oIdx)} soal ${qIdx + 1}`}
                        value={opt}
                        onChange={(e) => {
                          const nextOpts = [...q.options];
                          nextOpts[oIdx] = e.target.value;
                          const next = [...questions];
                          next[qIdx] = { ...q, options: nextOpts };
                          setQuestions(next);
                        }}
                        className="flex-1 px-2.5 py-1.5 text-xs border border-slate-300 rounded bg-white"
                        required
                      />
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        <button
          type="submit"
          disabled={submitting}
          className="px-5 py-2.5 bg-[var(--brand-primary,#0F2A4A)] hover:opacity-90 text-white text-sm font-semibold rounded-md disabled:opacity-60"
        >
          {submitting
            ? 'Mengirim...'
            : taskType === 'pretest'
              ? 'Publikasikan Pre-test'
              : 'Kirim Tugas ke Siswa'}
        </button>
      </form>
    </section>
  );
}
