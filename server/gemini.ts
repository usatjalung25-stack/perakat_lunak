import zlib from 'node:zlib';
import { GoogleGenAI, Type } from '@google/genai';
import { parseGeminiQuestionsPayload } from '../src/shared/domain.ts';
import type { PretestQuestion } from '../src/shared/types.ts';

function extractDocxXmlText(zipBuffer: Buffer): string {
  let offset = 0;
  while (offset + 30 <= zipBuffer.length) {
    const sig = zipBuffer.readUInt32LE(offset);
    if (sig !== 0x04034b50) break;
    const compression = zipBuffer.readUInt16LE(offset + 8);
    const compressedSize = zipBuffer.readUInt32LE(offset + 18);
    const fileNameLen = zipBuffer.readUInt16LE(offset + 26);
    const extraLen = zipBuffer.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const nameEnd = nameStart + fileNameLen;
    if (nameEnd > zipBuffer.length) break;
    const entryName = zipBuffer.toString('utf8', nameStart, nameEnd);
    const dataStart = nameEnd + extraLen;
    const dataEnd = compressedSize > 0 ? dataStart + compressedSize : zipBuffer.length;

    if (entryName === 'word/document.xml' && dataEnd <= zipBuffer.length) {
      const payload = zipBuffer.subarray(dataStart, dataEnd);
      const xmlBuf =
        compression === 0
          ? payload
          : compression === 8
            ? zlib.inflateRawSync(payload)
            : null;
      if (xmlBuf) {
        return xmlBuf
          .toString('utf8')
          .replace(/<w:p[^>]*>/g, '\n')
          .replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
      }
    }
    if (compressedSize === 0) break;
    offset = dataEnd;
  }
  return '';
}

function inferMimeType(fileName: string, rawMime: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.txt')) return 'text/plain';
  if (lower.endsWith('.md')) return 'text/markdown';
  if (lower.endsWith('.csv')) return 'text/csv';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.docx')) {
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  }
  return rawMime || 'application/octet-stream';
}

export async function generatePretestFromMaterial(input: {
  fileName: string;
  mimeType: string;
  fileBase64: string;
  questionCount?: number;
  subject?: string;
}): Promise<{
  titleSuggestion?: string;
  descriptionSuggestion?: string;
  questions: PretestQuestion[];
}> {
  const apiKey = (process.env.GEMINI_API_KEY ?? '').trim();
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY belum dikonfigurasi di Secrets AI Studio sehingga pembuatan soal otomatis dari file belum dapat dijalankan.',
    );
  }

  const count = Math.max(1, Math.min(20, Math.round(Number(input.questionCount ?? 5))));
  const cleanedBase64 = input.fileBase64.includes(',')
    ? (input.fileBase64.split(',')[1] ?? '')
    : input.fileBase64;

  if (!cleanedBase64) {
    throw new Error('Isi file materi kosong.');
  }

  const buffer = Buffer.from(cleanedBase64, 'base64');
  if (buffer.length > 4 * 1024 * 1024) {
    throw new Error('Ukuran file materi maksimal 4 MB.');
  }

  const mimeType = inferMimeType(input.fileName, input.mimeType);
  const subjectHint = input.subject?.trim() ? `Mata pelajaran: ${input.subject.trim()}. ` : '';

  const instructionPrompt =
    `Anda adalah asisten penyusun soal akademik sekolah/kampus di Indonesia. ${subjectHint}` +
    `Berdasarkan materi pada file "${input.fileName}", buatkan tepat ${count} soal Pre-test pilihan ganda berbahasa Indonesia yang akurat, jelas, dan menguji pemahaman konsep inti materi. ` +
    `Setiap soal wajib memiliki tepat 4 pilihan jawaban dan tepat 1 kunci jawaban yang benar (correctIndex 0 sampai 3). ` +
    `Berikan juga judul pre-test singkat (titleSuggestion) dan instruksi singkat (descriptionSuggestion).`;

  const contents: Array<
    string | { inlineData: { data: string; mimeType: string } }
  > = [instructionPrompt];

  if (
    mimeType.startsWith('text/') ||
    mimeType === 'application/json'
  ) {
    const decodedText = buffer.toString('utf8').slice(0, 60_000).trim();
    if (!decodedText) {
      throw new Error('File teks tidak berisi materi yang dapat dibaca.');
    }
    contents.push(`--- ISI MATERI (${input.fileName}) ---\n${decodedText}`);
  } else if (
    mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    const docxText = extractDocxXmlText(buffer).slice(0, 60_000);
    if (!docxText) {
      throw new Error(
        'Tidak dapat mengekstrak teks dari file DOCX tersebut. Simpan materi sebagai PDF atau TXT lalu coba lagi.',
      );
    }
    contents.push(`--- ISI MATERI DOCX (${input.fileName}) ---\n${docxText}`);
  } else if (
    mimeType === 'application/pdf' ||
    mimeType === 'image/png' ||
    mimeType === 'image/jpeg' ||
    mimeType === 'image/webp'
  ) {
    contents.push({
      inlineData: {
        data: cleanedBase64,
        mimeType,
      },
    });
  } else {
    throw new Error(
      `Format file "${input.fileName}" belum didukung untuk generasi soal otomatis. Gunakan PDF, TXT, MD, CSV, DOCX, atau gambar (PNG/JPG).`,
    );
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents,
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          titleSuggestion: { type: Type.STRING },
          descriptionSuggestion: { type: Type.STRING },
          questions: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                prompt: { type: Type.STRING },
                options: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
                correctIndex: { type: Type.INTEGER },
              },
              required: ['prompt', 'options', 'correctIndex'],
            },
          },
        },
        required: ['questions'],
      },
    },
  });

  return parseGeminiQuestionsPayload(response.text ?? '');
}
