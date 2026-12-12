import type { User } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  writeBatch,
} from 'firebase/firestore';
import { isHexColor, sanitizePlainText } from '../shared/domain.ts';
import type {
  AnnouncementItem,
  AttendanceRecord,
  BannerPhotoStyle,
  Classroom,
  LearningTask,
  ParentRecord,
  ScheduleItem,
  SchoolGeofenceSettings,
  UserAccount,
} from '../shared/types.ts';
import { db, handleFirestoreError, OperationType } from './client.ts';

export type PortalUserSyncInput = UserAccount;
export type ParentSyncInput = ParentRecord;

export interface AdminSyncTeacherInput {
  id: string;
  userId: string;
  nip: string;
  name: string;
  subRole: string;
  isHomeroom?: boolean;
  isPicketOrBk?: boolean;
}

export interface AdminSyncStudentInput {
  nis: string;
  userId: string;
  classId: string;
  name: string;
  className: string;
  parentName: string;
  parentUsername?: string;
}

export interface AdminSyncPayload {
  settings: SchoolGeofenceSettings;
  users?: PortalUserSyncInput[];
  parents?: ParentSyncInput[];
  classes: Classroom[];
  teachers: AdminSyncTeacherInput[];
  students: AdminSyncStudentInput[];
  schedules: ScheduleItem[];
  announcements: AnnouncementItem[];
  tasks: LearningTask[];
  attendances: AttendanceRecord[];
}

export interface CloudRestorePayload {
  settings: Partial<SchoolGeofenceSettings> | null;
  users: PortalUserSyncInput[];
  parents: ParentSyncInput[];
  classes: Classroom[];
  teachers: AdminSyncTeacherInput[];
  students: AdminSyncStudentInput[];
  schedules: ScheduleItem[];
  announcements: AnnouncementItem[];
  tasks: LearningTask[];
  attendances: AttendanceRecord[];
}

const VALID_ID_RE = /^[a-zA-Z0-9_-]+$/;
const VALID_DAYS = new Set(['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu']);
const VALID_ANNOUNCEMENT_CATS = new Set(['Umum', 'Penting', 'Jadwal', 'Ujian']);
const VALID_ATTENDANCE_STATUSES = new Set(['Hadir', 'Izin', 'Sakit', 'Alpa']);
const VALID_VERIFICATION_METHODS = new Set(['qr', 'sandi', 'guru', 'admin']);

function toSafeDocId(raw: string, fallbackPrefix: string): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 128);
  if (cleaned && VALID_ID_RE.test(cleaned)) {
    return cleaned;
  }
  return `${fallbackPrefix}_1`;
}

function safeText(raw: unknown, maxLen: number, fallback = ''): string {
  const cleaned = sanitizePlainText(raw, maxLen);
  return cleaned || fallback;
}

function safeAssetUrl(raw: unknown): string {
  const str = typeof raw === 'string' ? raw.trim() : '';
  if (!str || str.startsWith('data:')) {
    return '';
  }
  return str.slice(0, 500);
}

function buildCompactRoleThemesJson(roleThemes: SchoolGeofenceSettings['roleThemes']): string {
  const raw = roleThemes ?? {};
  const direct = JSON.stringify(raw);
  if (direct.length <= 8000) return direct;

  // Compact each role's subtitle cleanly before serializing so JSON remains 100% valid
  const trimmed: Record<string, Record<string, unknown>> = {};
  for (const [role, theme] of Object.entries(raw)) {
    if (!theme || typeof theme !== 'object') continue;
    trimmed[role] = {
      ...theme,
      welcomeSubtitle:
        typeof theme.welcomeSubtitle === 'string' ? theme.welcomeSubtitle.slice(0, 240) : '',
    };
  }
  const compacted = JSON.stringify(trimmed);
  return compacted.length <= 8000 ? compacted : '{}';
}

function buildPortalSettingsDoc(settings: SchoolGeofenceSettings, uid: string) {
  const lat = Number.isFinite(settings.latitude)
    ? Math.max(-90, Math.min(90, settings.latitude))
    : -7.7872;
  const lon = Number.isFinite(settings.longitude)
    ? Math.max(-180, Math.min(180, settings.longitude))
    : 110.4085;
  const radius = Number.isFinite(settings.radiusMeters)
    ? Math.max(20, Math.min(50000, Math.round(settings.radiusMeters)))
    : 150;

  return {
    schoolName: safeText(settings.schoolName, 160, 'Sekolah SIAKAD'),
    academicTerm: safeText(settings.academicTerm, 100, 'Semester Gasal'),
    portalTitle: safeText(settings.portalTitle, 120, 'SIAKAD E-Learning'),
    heroHeadline: safeText(settings.heroHeadline, 200, 'Portal Presensi & Pembelajaran Digital'),
    heroDescription: safeText(settings.heroDescription, 600, ''),
    heroBackgroundUrl: safeAssetUrl(settings.heroBackgroundUrl),
    heroBannerStyleJson: JSON.stringify(settings.heroBannerStyle ?? {}).slice(0, 500),
    footerText: safeText(settings.footerText, 240, ''),
    roleThemesJson: buildCompactRoleThemesJson(settings.roleThemes),
    pageBackgroundColor: isHexColor(settings.pageBackgroundColor ?? '')
      ? (settings.pageBackgroundColor as string).trim()
      : '#F4F6F9',
    primaryColor: isHexColor(settings.primaryColor) ? settings.primaryColor.trim() : '#0F2A4A',
    sidebarColor: isHexColor(settings.sidebarColor) ? settings.sidebarColor.trim() : '#0F2A4A',
    logoUrl: safeAssetUrl(settings.logoUrl),
    latitude: lat,
    longitude: lon,
    radiusMeters: radius,
    strictGeofence: Boolean(settings.strictGeofence),
    updatedBy: safeText(settings.updatedBy, 120, 'Administrator'),
    ownerUid: uid,
  };
}

function requireVerifiedAdminUid(firebaseUser: User): string {
  if (!firebaseUser.emailVerified) {
    throw new Error('Akun Google belum terverifikasi email sehingga tidak dapat menulis ke Firestore.');
  }
  return firebaseUser.uid;
}

export async function ensureAdminMemberRecord(firebaseUser: User): Promise<string> {
  const uid = requireVerifiedAdminUid(firebaseUser);
  const docPath = `admins/${uid}`;
  const docRef = doc(db, 'admins', uid);

  let existingSnap;
  try {
    existingSnap = await getDoc(docRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, docPath);
  }

  if (!existingSnap.exists()) {
    try {
      await setDoc(docRef, {
        uid,
        email: safeText(firebaseUser.email || 'admin@siakad.local', 160, 'admin@siakad.local'),
        displayName: safeText(firebaseUser.displayName || firebaseUser.email || 'Admin Sekolah', 120, 'Admin Sekolah'),
        ownerUid: uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, docPath);
    }
  }
  return uid;
}

export function computeAdminSyncFingerprint(data: AdminSyncPayload): string {
  const settings = data.settings;
  return JSON.stringify({
    s: {
      schoolName: settings.schoolName,
      academicTerm: settings.academicTerm,
      portalTitle: settings.portalTitle,
      heroHeadline: settings.heroHeadline,
      heroDescription: settings.heroDescription ?? '',
      heroBackgroundUrl: safeAssetUrl(settings.heroBackgroundUrl),
      heroBannerStyle: settings.heroBannerStyle ?? {},
      footerText: settings.footerText ?? '',
      roleThemes: settings.roleThemes ?? {},
      pageBackgroundColor: settings.pageBackgroundColor ?? '#F4F6F9',
      primaryColor: settings.primaryColor,
      sidebarColor: settings.sidebarColor,
      logoUrl: safeAssetUrl(settings.logoUrl),
      latitude: settings.latitude,
      longitude: settings.longitude,
      radiusMeters: settings.radiusMeters,
      strictGeofence: settings.strictGeofence,
    },
    u: (data.users ?? []).map((u) => ({
      id: u.id,
      username: u.username,
      nisnOrNip: u.nisnOrNip,
      name: u.name,
      role: u.role,
      subRole: u.subRole ?? '',
      passwordHash: u.passwordHash,
      active: u.active,
    })),
    p: data.parents ?? [],
    c: data.classes,
    t: data.teachers,
    st: data.students,
    sc: data.schedules,
    a: data.announcements,
    tk: data.tasks,
    at: data.attendances.slice(0, 200),
  });
}

async function listExistingDocIds(adminUid: string, collectionName: string): Promise<Set<string>> {
  const subPath = `admins/${adminUid}/${collectionName}`;
  try {
    const snap = await getDocs(query(collection(db, 'admins', adminUid, collectionName), limit(500)));
    return new Set(snap.docs.map((d) => d.id));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, subPath);
  }
}

type SyncOp =
  | { kind: 'set'; path: string; ref: ReturnType<typeof doc>; payload: Record<string, unknown> }
  | { kind: 'update'; path: string; ref: ReturnType<typeof doc>; payload: Record<string, unknown> }
  | { kind: 'delete'; path: string; ref: ReturnType<typeof doc> };

async function commitBatchedOps(ops: SyncOp[]): Promise<void> {
  const CHUNK_SIZE = 350;
  for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
    const chunk = ops.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);
    for (const op of chunk) {
      if (op.kind === 'set') {
        batch.set(op.ref, op.payload);
      } else if (op.kind === 'update') {
        batch.update(op.ref, op.payload);
      } else {
        batch.delete(op.ref);
      }
    }
    try {
      await batch.commit();
    } catch (err) {
      const sample = chunk[0];
      const opType =
        sample?.kind === 'delete'
          ? OperationType.DELETE
          : sample?.kind === 'update'
            ? OperationType.UPDATE
            : OperationType.CREATE;
      handleFirestoreError(err, opType, sample?.path ?? 'batch');
    }
  }
}

export async function syncAdminDataToFirestore(
  firebaseUser: User,
  data: AdminSyncPayload,
): Promise<{ syncedCount: number }> {
  const uid = await ensureAdminMemberRecord(firebaseUser);

  const [
    existingSettings,
    existingPortalUsers,
    existingParents,
    existingClasses,
    existingTeachers,
    existingStudents,
    existingSchedules,
    existingAnnouncements,
    existingTasks,
    existingAttendances,
  ] = await Promise.all([
    listExistingDocIds(uid, 'portal_settings'),
    listExistingDocIds(uid, 'portal_users'),
    listExistingDocIds(uid, 'parents'),
    listExistingDocIds(uid, 'classes'),
    listExistingDocIds(uid, 'teachers'),
    listExistingDocIds(uid, 'students'),
    listExistingDocIds(uid, 'schedules'),
    listExistingDocIds(uid, 'announcements'),
    listExistingDocIds(uid, 'tasks'),
    listExistingDocIds(uid, 'attendances'),
  ]);

  const ops: SyncOp[] = [];

  // 1. Portal settings
  const settingsData = buildPortalSettingsDoc(data.settings, uid);
  const settingsRef = doc(db, 'admins', uid, 'portal_settings', 'main');
  if (existingSettings.has('main')) {
    const { ownerUid: _omitOwner, ...mutableSettings } = settingsData;
    ops.push({
      kind: 'update',
      path: `admins/${uid}/portal_settings/main`,
      ref: settingsRef,
      payload: { ...mutableSettings, updatedAt: serverTimestamp() },
    });
  } else {
    ops.push({
      kind: 'set',
      path: `admins/${uid}/portal_settings/main`,
      ref: settingsRef,
      payload: { ...settingsData, createdAt: serverTimestamp(), updatedAt: serverTimestamp() },
    });
  }

  // 1b. Portal Users (with salted scrypt passwordHash so all accounts log in cleanly across devices)
  const HASH_RE = /^[0-9a-fA-F]{32}:[0-9a-fA-F]{128}$/;
  const desiredUserIds = new Set<string>();
  for (const usr of data.users ?? []) {
    if (!usr || !HASH_RE.test(String(usr.passwordHash ?? ''))) continue;
    const docId = toSafeDocId(usr.id, 'usr');
    desiredUserIds.add(docId);
    const ref = doc(db, 'admins', uid, 'portal_users', docId);
    const safeRole =
      usr.role === 'admin' || usr.role === 'guru' || usr.role === 'siswa' || usr.role === 'orang_tua'
        ? usr.role
        : 'siswa';
    const mutable = {
      username: safeText(usr.username, 80, docId),
      nisnOrNip: safeText(usr.nisnOrNip, 80, safeText(usr.username, 80, docId)),
      name: safeText(usr.name, 140, safeText(usr.username, 80, docId)),
      role: safeRole,
      subRole: safeText(usr.subRole ?? '', 160),
      passwordHash: String(usr.passwordHash).trim(),
      active: usr.active !== false,
    };
    if (existingPortalUsers.has(docId)) {
      ops.push({
        kind: 'update',
        path: `admins/${uid}/portal_users/${docId}`,
        ref,
        payload: { ...mutable, updatedAt: serverTimestamp() },
      });
    } else {
      ops.push({
        kind: 'set',
        path: `admins/${uid}/portal_users/${docId}`,
        ref,
        payload: {
          id: docId,
          ...mutable,
          ownerUid: uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
      });
    }
  }
  for (const oldId of existingPortalUsers) {
    if (!desiredUserIds.has(oldId)) {
      ops.push({
        kind: 'delete',
        path: `admins/${uid}/portal_users/${oldId}`,
        ref: doc(db, 'admins', uid, 'portal_users', oldId),
      });
    }
  }

  // 1c. Parents
  const desiredParentIds = new Set<string>();
  for (const par of data.parents ?? []) {
    const docId = toSafeDocId(par.id, 'par');
    desiredParentIds.add(docId);
    const ref = doc(db, 'admins', uid, 'parents', docId);
    const mutable = {
      userId: toSafeDocId(par.userId, 'usr'),
      phone: safeText(par.phone ?? '', 40),
      childNisList: Array.isArray(par.childNisList)
        ? par.childNisList.map((n) => safeText(n, 64)).filter(Boolean).slice(0, 20)
        : [],
    };
    if (existingParents.has(docId)) {
      ops.push({
        kind: 'update',
        path: `admins/${uid}/parents/${docId}`,
        ref,
        payload: { ...mutable, updatedAt: serverTimestamp() },
      });
    } else {
      ops.push({
        kind: 'set',
        path: `admins/${uid}/parents/${docId}`,
        ref,
        payload: {
          id: docId,
          ...mutable,
          ownerUid: uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
      });
    }
  }
  for (const oldId of existingParents) {
    if (!desiredParentIds.has(oldId)) {
      ops.push({
        kind: 'delete',
        path: `admins/${uid}/parents/${oldId}`,
        ref: doc(db, 'admins', uid, 'parents', oldId),
      });
    }
  }

  // 2. Classes
  const desiredClassIds = new Set<string>();
  for (const cls of data.classes) {
    const docId = toSafeDocId(cls.id, 'cls');
    desiredClassIds.add(docId);
    const ref = doc(db, 'admins', uid, 'classes', docId);
    const mutable = {
      name: safeText(cls.name, 100, docId),
      homeroomTeacherId: safeText(cls.homeroomTeacherId, 128, ''),
    };
    if (existingClasses.has(docId)) {
      ops.push({ kind: 'update', path: `admins/${uid}/classes/${docId}`, ref, payload: { ...mutable, updatedAt: serverTimestamp() } });
    } else {
      ops.push({
        kind: 'set',
        path: `admins/${uid}/classes/${docId}`,
        ref,
        payload: { id: docId, ...mutable, ownerUid: uid, createdAt: serverTimestamp(), updatedAt: serverTimestamp() },
      });
    }
  }
  for (const oldId of existingClasses) {
    if (!desiredClassIds.has(oldId)) {
      ops.push({ kind: 'delete', path: `admins/${uid}/classes/${oldId}`, ref: doc(db, 'admins', uid, 'classes', oldId) });
    }
  }

  // 3. Teachers
  const desiredTeacherIds = new Set<string>();
  for (const t of data.teachers) {
    const docId = toSafeDocId(t.id, 'guru');
    desiredTeacherIds.add(docId);
    const ref = doc(db, 'admins', uid, 'teachers', docId);
    const mutable = {
      userId: safeText(t.userId, 128, docId),
      nip: safeText(t.nip, 64, docId),
      name: safeText(t.name, 140, docId),
      subRole: safeText(t.subRole, 160, ''),
      isHomeroom: Boolean(t.isHomeroom),
      isPicketOrBk: Boolean(t.isPicketOrBk),
    };
    if (existingTeachers.has(docId)) {
      ops.push({ kind: 'update', path: `admins/${uid}/teachers/${docId}`, ref, payload: { ...mutable, updatedAt: serverTimestamp() } });
    } else {
      ops.push({
        kind: 'set',
        path: `admins/${uid}/teachers/${docId}`,
        ref,
        payload: { id: docId, ...mutable, ownerUid: uid, createdAt: serverTimestamp(), updatedAt: serverTimestamp() },
      });
    }
  }
  for (const oldId of existingTeachers) {
    if (!desiredTeacherIds.has(oldId)) {
      ops.push({ kind: 'delete', path: `admins/${uid}/teachers/${oldId}`, ref: doc(db, 'admins', uid, 'teachers', oldId) });
    }
  }

  // 4. Students
  const desiredStudentIds = new Set<string>();
  for (const st of data.students) {
    const docId = toSafeDocId(st.userId || st.nis, 'stu');
    desiredStudentIds.add(docId);
    const ref = doc(db, 'admins', uid, 'students', docId);
    const mutable = {
      nis: safeText(st.nis, 64, docId),
      name: safeText(st.name, 140, st.nis),
      classId: safeText(st.classId, 128, 'cls'),
      className: safeText(st.className, 100, ''),
      parentName: safeText(st.parentName, 140, ''),
      parentUsername: safeText(st.parentUsername ?? '', 80, ''),
    };
    if (existingStudents.has(docId)) {
      ops.push({ kind: 'update', path: `admins/${uid}/students/${docId}`, ref, payload: { ...mutable, updatedAt: serverTimestamp() } });
    } else {
      ops.push({
        kind: 'set',
        path: `admins/${uid}/students/${docId}`,
        ref,
        payload: { userId: docId, ...mutable, ownerUid: uid, createdAt: serverTimestamp(), updatedAt: serverTimestamp() },
      });
    }
  }
  for (const oldId of existingStudents) {
    if (!desiredStudentIds.has(oldId)) {
      ops.push({ kind: 'delete', path: `admins/${uid}/students/${oldId}`, ref: doc(db, 'admins', uid, 'students', oldId) });
    }
  }

  // 5. Schedules
  const desiredScheduleIds = new Set<string>();
  for (const sc of data.schedules) {
    const docId = toSafeDocId(sc.id, 'sch');
    desiredScheduleIds.add(docId);
    const ref = doc(db, 'admins', uid, 'schedules', docId);
    const mutable = {
      classId: safeText(sc.classId, 128, 'cls'),
      teacherId: safeText(sc.teacherId, 128, 'guru'),
      subject: safeText(sc.subject, 120, 'Mata Pelajaran'),
      dayOfWeek: VALID_DAYS.has(sc.dayOfWeek) ? sc.dayOfWeek : 'Senin',
      timeSlot: safeText(sc.timeSlot, 60, '07:30 - 09:00'),
      room: safeText(sc.room, 100, 'Ruang Kelas'),
    };
    if (existingSchedules.has(docId)) {
      ops.push({ kind: 'update', path: `admins/${uid}/schedules/${docId}`, ref, payload: { ...mutable, updatedAt: serverTimestamp() } });
    } else {
      ops.push({
        kind: 'set',
        path: `admins/${uid}/schedules/${docId}`,
        ref,
        payload: { id: docId, ...mutable, ownerUid: uid, createdAt: serverTimestamp(), updatedAt: serverTimestamp() },
      });
    }
  }
  for (const oldId of existingSchedules) {
    if (!desiredScheduleIds.has(oldId)) {
      ops.push({ kind: 'delete', path: `admins/${uid}/schedules/${oldId}`, ref: doc(db, 'admins', uid, 'schedules', oldId) });
    }
  }

  // 6. Announcements
  const desiredAnnouncementIds = new Set<string>();
  for (const ann of data.announcements) {
    const docId = toSafeDocId(ann.id, 'ann');
    desiredAnnouncementIds.add(docId);
    const ref = doc(db, 'admins', uid, 'announcements', docId);
    const mutable = {
      title: safeText(ann.title, 180, 'Pengumuman'),
      content: safeText(ann.content, 2000, '-'),
      category: VALID_ANNOUNCEMENT_CATS.has(ann.category) ? ann.category : 'Umum',
      classId: safeText(ann.classId, 128, 'ALL'),
      authorName: safeText(ann.authorName, 140, 'Admin'),
    };
    if (existingAnnouncements.has(docId)) {
      ops.push({ kind: 'update', path: `admins/${uid}/announcements/${docId}`, ref, payload: { ...mutable, updatedAt: serverTimestamp() } });
    } else {
      ops.push({
        kind: 'set',
        path: `admins/${uid}/announcements/${docId}`,
        ref,
        payload: { id: docId, ...mutable, ownerUid: uid, createdAt: serverTimestamp(), updatedAt: serverTimestamp() },
      });
    }
  }
  for (const oldId of existingAnnouncements) {
    if (!desiredAnnouncementIds.has(oldId)) {
      ops.push({ kind: 'delete', path: `admins/${uid}/announcements/${oldId}`, ref: doc(db, 'admins', uid, 'announcements', oldId) });
    }
  }

  // 7. Tasks & Pretests
  const desiredTaskIds = new Set<string>();
  for (const tk of data.tasks) {
    const docId = toSafeDocId(tk.id, 'tsk');
    desiredTaskIds.add(docId);
    const ref = doc(db, 'admins', uid, 'tasks', docId);
    const boundedQuestions = Array.isArray(tk.questions)
      ? tk.questions.slice(0, 50).map((q, idx) => ({
          id: safeText(q.id, 32, `q${idx + 1}`),
          prompt: safeText(q.prompt, 500, 'Soal'),
          options: Array.isArray(q.options) ? q.options.slice(0, 6).map((o) => safeText(o, 200, 'Pilihan')) : [],
          correctIndex: typeof q.correctIndex === 'number' ? Math.max(0, Math.min(5, Math.round(q.correctIndex))) : 0,
        }))
      : [];
    const mutable: Record<string, unknown> = {
      type: tk.type === 'pretest' ? 'pretest' : 'tugas',
      title: safeText(tk.title, 180, 'Tugas'),
      subject: safeText(tk.subject, 120, 'Umum'),
      classId: safeText(tk.classId, 128, 'ALL'),
      description: safeText(tk.description, 2000, ''),
      deadline: safeText(tk.deadline, 64, new Date().toISOString().slice(0, 16)),
      durationMinutes:
        typeof tk.durationMinutes === 'number' && Number.isFinite(tk.durationMinutes)
          ? Math.max(1, Math.min(300, Math.round(tk.durationMinutes)))
          : 15,
      createdByName: safeText(tk.createdByName, 140, 'Admin'),
      createdByRole:
        tk.createdByRole === 'admin' || tk.createdByRole === 'guru' ? tk.createdByRole : 'admin',
      questionCount: boundedQuestions.length,
      questions: boundedQuestions,
    };
    if (existingTasks.has(docId)) {
      ops.push({ kind: 'update', path: `admins/${uid}/tasks/${docId}`, ref, payload: { ...mutable, updatedAt: serverTimestamp() } });
    } else {
      ops.push({
        kind: 'set',
        path: `admins/${uid}/tasks/${docId}`,
        ref,
        payload: { id: docId, ...mutable, ownerUid: uid, createdAt: serverTimestamp(), updatedAt: serverTimestamp() },
      });
    }
  }
  for (const oldId of existingTasks) {
    if (!desiredTaskIds.has(oldId)) {
      ops.push({ kind: 'delete', path: `admins/${uid}/tasks/${oldId}`, ref: doc(db, 'admins', uid, 'tasks', oldId) });
    }
  }

  // 8. Attendances (sync up to latest 250 records cleanly)
  const desiredAttendanceIds = new Set<string>();
  for (const att of data.attendances.slice(0, 250)) {
    const docId = toSafeDocId(att.id, 'att');
    desiredAttendanceIds.add(docId);
    const ref = doc(db, 'admins', uid, 'attendances', docId);
    const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(att.date)
      ? att.date
      : new Date().toISOString().slice(0, 10);
    const mutable = {
      nis: safeText(att.nis, 64, '0'),
      scheduleId: safeText(att.scheduleId, 128, 'sch'),
      date: safeDate,
      status: VALID_ATTENDANCE_STATUSES.has(att.status) ? att.status : 'Hadir',
      recordedBy: safeText(att.recordedBy, 140, 'Admin'),
      recordedAt: safeText(att.recordedAt, 64, new Date().toISOString()),
      note: safeText(att.note ?? '', 500, ''),
      verificationMethod: VALID_VERIFICATION_METHODS.has(att.verificationMethod ?? '')
        ? att.verificationMethod
        : 'admin',
      editedByAdmin: Boolean(att.editedByAdmin),
    };
    if (existingAttendances.has(docId)) {
      ops.push({ kind: 'update', path: `admins/${uid}/attendances/${docId}`, ref, payload: { ...mutable, updatedAt: serverTimestamp() } });
    } else {
      ops.push({
        kind: 'set',
        path: `admins/${uid}/attendances/${docId}`,
        ref,
        payload: { id: docId, ...mutable, ownerUid: uid, createdAt: serverTimestamp(), updatedAt: serverTimestamp() },
      });
    }
  }
  for (const oldId of existingAttendances) {
    if (!desiredAttendanceIds.has(oldId)) {
      ops.push({ kind: 'delete', path: `admins/${uid}/attendances/${oldId}`, ref: doc(db, 'admins', uid, 'attendances', oldId) });
    }
  }

  await commitBatchedOps(ops);
  return { syncedCount: ops.length };
}

export async function loadAdminDataFromFirestore(firebaseUser: User): Promise<CloudRestorePayload> {
  const uid = await ensureAdminMemberRecord(firebaseUser);

  let settings: Partial<SchoolGeofenceSettings> | null = null;
  try {
    const settingsSnap = await getDoc(doc(db, 'admins', uid, 'portal_settings', 'main'));
    if (settingsSnap.exists()) {
      const raw = settingsSnap.data();
      let parsedRoleThemes: SchoolGeofenceSettings['roleThemes'] | undefined;
      if (typeof raw.roleThemesJson === 'string' && raw.roleThemesJson.trim()) {
        try {
          const obj = JSON.parse(raw.roleThemesJson) as SchoolGeofenceSettings['roleThemes'];
          if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
            parsedRoleThemes = obj;
          }
        } catch {
          // Ignore malformed roleThemesJson
        }
      }
      let parsedHeroBannerStyle: BannerPhotoStyle | undefined;
      if (typeof raw.heroBannerStyleJson === 'string' && raw.heroBannerStyleJson.trim()) {
        try {
          const styleObj = JSON.parse(raw.heroBannerStyleJson) as BannerPhotoStyle;
          if (styleObj && typeof styleObj === 'object' && !Array.isArray(styleObj)) {
            parsedHeroBannerStyle = styleObj;
          }
        } catch {
          // Ignore malformed heroBannerStyleJson
        }
      }
      settings = {
        schoolName: String(raw.schoolName ?? ''),
        academicTerm: String(raw.academicTerm ?? ''),
        portalTitle: String(raw.portalTitle ?? ''),
        heroHeadline: String(raw.heroHeadline ?? ''),
        heroDescription: typeof raw.heroDescription === 'string' ? raw.heroDescription : '',
        heroBackgroundUrl: typeof raw.heroBackgroundUrl === 'string' ? raw.heroBackgroundUrl : '',
        heroBannerStyle: parsedHeroBannerStyle,
        footerText: typeof raw.footerText === 'string' ? raw.footerText : '',
        roleThemes: parsedRoleThemes,
        pageBackgroundColor: typeof raw.pageBackgroundColor === 'string' ? raw.pageBackgroundColor : '#F4F6F9',
        primaryColor: String(raw.primaryColor ?? '#0F2A4A'),
        sidebarColor: String(raw.sidebarColor ?? '#0F2A4A'),
        logoUrl: typeof raw.logoUrl === 'string' ? raw.logoUrl : '',
        latitude: Number(raw.latitude ?? -7.7872),
        longitude: Number(raw.longitude ?? 110.4085),
        radiusMeters: Number(raw.radiusMeters ?? 150),
        strictGeofence: Boolean(raw.strictGeofence),
      };
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `admins/${uid}/portal_settings/main`);
  }

  async function readCol<T>(name: string, mapper: (raw: Record<string, unknown>, id: string) => T): Promise<T[]> {
    const subPath = `admins/${uid}/${name}`;
    try {
      const snap = await getDocs(query(collection(db, 'admins', uid, name), limit(500)));
      return snap.docs.map((d) => mapper(d.data() as Record<string, unknown>, d.id));
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, subPath);
    }
  }

  const [users, parents, classes, teachers, students, schedules, announcements, tasks, attendances] =
    await Promise.all([
      readCol<PortalUserSyncInput>('portal_users', (r, id) => ({
        id: String(r.id ?? id),
        username: String(r.username ?? ''),
        nisnOrNip: String(r.nisnOrNip ?? r.username ?? ''),
        name: String(r.name ?? r.username ?? ''),
        role:
          r.role === 'admin' || r.role === 'guru' || r.role === 'siswa' || r.role === 'orang_tua'
            ? r.role
            : 'siswa',
        subRole: typeof r.subRole === 'string' && r.subRole ? r.subRole : undefined,
        passwordHash: String(r.passwordHash ?? ''),
        active: r.active !== false,
        createdAt: new Date().toISOString(),
      })),
      readCol<ParentSyncInput>('parents', (r, id) => ({
        id: String(r.id ?? id),
        userId: String(r.userId ?? ''),
        phone: String(r.phone ?? '-'),
        childNisList: Array.isArray(r.childNisList)
          ? r.childNisList.map((n) => String(n)).filter(Boolean)
          : [],
      })),
      readCol<Classroom>('classes', (r, id) => ({
        id: String(r.id ?? id),
        name: String(r.name ?? ''),
        homeroomTeacherId: String(r.homeroomTeacherId ?? ''),
      })),
      readCol<AdminSyncTeacherInput>('teachers', (r, id) => ({
        id: String(r.id ?? id),
        userId: String(r.userId ?? ''),
        nip: String(r.nip ?? ''),
        name: String(r.name ?? ''),
        subRole: String(r.subRole ?? ''),
        isHomeroom: Boolean(r.isHomeroom),
        isPicketOrBk: Boolean(r.isPicketOrBk),
      })),
      readCol<AdminSyncStudentInput>('students', (r, id) => ({
        nis: String(r.nis ?? ''),
        userId: String(r.userId ?? id),
        classId: String(r.classId ?? ''),
        name: String(r.name ?? ''),
        className: String(r.className ?? ''),
        parentName: String(r.parentName ?? ''),
        parentUsername: typeof r.parentUsername === 'string' ? r.parentUsername : '',
      })),
      readCol<ScheduleItem>('schedules', (r, id) => ({
        id: String(r.id ?? id),
        classId: String(r.classId ?? ''),
        teacherId: String(r.teacherId ?? ''),
        subject: String(r.subject ?? ''),
        dayOfWeek: String(r.dayOfWeek ?? 'Senin'),
        timeSlot: String(r.timeSlot ?? '07:30 - 09:00'),
        room: String(r.room ?? 'Ruang Kelas'),
      })),
      readCol<AnnouncementItem>('announcements', (r, id) => ({
        id: String(r.id ?? id),
        title: String(r.title ?? ''),
        content: String(r.content ?? ''),
        category: (r.category as AnnouncementItem['category']) ?? 'Umum',
        classId: String(r.classId ?? 'ALL'),
        authorUserId: String(r.ownerUid ?? 'u-admin'),
        authorName: String(r.authorName ?? 'Admin'),
        createdAt: new Date().toISOString(),
      })),
      readCol<LearningTask>('tasks', (r, id) => ({
        id: String(r.id ?? id),
        type: r.type === 'pretest' ? 'pretest' : 'tugas',
        title: String(r.title ?? ''),
        subject: String(r.subject ?? ''),
        classId: String(r.classId ?? 'ALL'),
        description: String(r.description ?? ''),
        deadline: String(r.deadline ?? ''),
        durationMinutes: typeof r.durationMinutes === 'number' ? r.durationMinutes : undefined,
        createdByUserId: String(r.ownerUid ?? 'u-admin'),
        createdByName: String(r.createdByName ?? 'Admin'),
        createdByRole: (r.createdByRole as LearningTask['createdByRole']) ?? 'admin',
        questions: Array.isArray(r.questions) ? (r.questions as LearningTask['questions']) : undefined,
        createdAt: new Date().toISOString(),
      })),
      readCol<AttendanceRecord>('attendances', (r, id) => ({
        id: String(r.id ?? id),
        nis: String(r.nis ?? ''),
        scheduleId: String(r.scheduleId ?? ''),
        date: String(r.date ?? ''),
        status: (r.status as AttendanceRecord['status']) ?? 'Hadir',
        recordedBy: String(r.recordedBy ?? 'Admin'),
        recordedAt: String(r.recordedAt ?? new Date().toISOString()),
        note: typeof r.note === 'string' ? r.note : undefined,
        verificationMethod: (r.verificationMethod as AttendanceRecord['verificationMethod']) ?? 'admin',
        editedByAdmin: Boolean(r.editedByAdmin),
      })),
    ]);

  return {
    settings,
    users,
    parents,
    classes,
    teachers,
    students,
    schedules,
    announcements,
    tasks,
    attendances,
  };
}
