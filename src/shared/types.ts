export type UserRole = 'siswa' | 'guru' | 'orang_tua' | 'admin';

export type AttendanceStatus = 'Hadir' | 'Izin' | 'Sakit' | 'Alpa';

export type LeaveCategory = 'Sakit' | 'Keperluan' | 'Izin Keluar';

export type LeaveStatus = 'Menunggu' | 'Disetujui' | 'Ditolak';

export type TaskType = 'tugas' | 'pretest';

export type AnnouncementCategory = 'Umum' | 'Penting' | 'Jadwal' | 'Ujian';

export type BannerPhotoFit = 'cover' | 'contain';
export type BannerPhotoPosition = 'center' | 'top' | 'bottom' | 'left' | 'right';
export type BannerOverlayTone = 'theme' | 'dark' | 'light' | 'none';
export type BannerHeightPreset = 'compact' | 'normal' | 'tall';

export interface BannerPhotoStyle {
  fit?: BannerPhotoFit;
  position?: BannerPhotoPosition;
  overlayTone?: BannerOverlayTone;
  overlayOpacity?: number;
  height?: BannerHeightPreset;
}

export interface RolePortalTheme {
  portalLabel: string;
  welcomeTitle: string;
  welcomeSubtitle: string;
  primaryColor: string;
  sidebarColor: string;
  pageBackgroundColor: string;
  bannerBackgroundUrl?: string;
  bannerFit?: BannerPhotoFit;
  bannerPosition?: BannerPhotoPosition;
  bannerOverlayTone?: BannerOverlayTone;
  bannerOverlayOpacity?: number;
  bannerHeight?: BannerHeightPreset;
}

export type RoleThemesConfig = Record<UserRole, RolePortalTheme>;

export interface PortalBranding {
  schoolName: string;
  academicTerm: string;
  portalTitle: string;
  heroHeadline: string;
  heroDescription?: string;
  heroBackgroundUrl?: string;
  heroBannerStyle?: BannerPhotoStyle;
  footerText?: string;
  pageBackgroundColor?: string;
  primaryColor: string;
  sidebarColor: string;
  logoUrl: string;
  roleThemes?: Partial<Record<UserRole, Partial<RolePortalTheme>>>;
}

export interface SchoolGeofenceSettings extends PortalBranding {
  latitude: number;
  longitude: number;
  radiusMeters: number;
  strictGeofence: boolean;
  updatedAt: string;
  updatedBy: string;
}

export interface AnnouncementItem {
  id: string;
  title: string;
  content: string;
  category: AnnouncementCategory;
  classId: string; // 'ALL' or specific classId
  authorUserId: string;
  authorName: string;
  createdAt: string;
}

export interface UserAccount {
  id: string;
  username: string; // NISN for siswa, NIP for guru, kode for orang_tua, 'admin' for admin
  nisnOrNip: string;
  name: string;
  role: UserRole;
  subRole?: string; // e.g. 'Guru Mapel · Wali Kelas · Guru Piket/BK'
  passwordHash: string;
  active: boolean;
  createdAt: string;
}

export interface PublicUser {
  id: string;
  username: string;
  nisnOrNip: string;
  name: string;
  role: UserRole;
  subRole?: string;
  classId?: string;
  className?: string;
  childNisList?: string[];
}

export interface Classroom {
  id: string;
  name: string;
  homeroomTeacherId: string; // id_guru
}

export interface StudentRecord {
  nis: string; // NIS / NISN
  userId: string;
  classId: string;
  parentId?: string;
}

export interface ParentRecord {
  id: string;
  userId: string;
  phone: string;
  childNisList: string[];
}

export interface TeacherRecord {
  id: string;
  userId: string;
  nip: string;
  isHomeroom: boolean;
  isPicketOrBk: boolean;
}

export interface ScheduleItem {
  id: string;
  classId: string;
  teacherId: string;
  subject: string;
  dayOfWeek: string; // 'Senin' | 'Selasa' | 'Rabu' | 'Kamis' | 'Jumat' | 'Sabtu'
  timeSlot: string; // e.g. '07:30 - 09:00'
  room: string;
}

export interface AttendanceRecord {
  id: string;
  nis: string;
  scheduleId: string;
  date: string; // YYYY-MM-DD
  status: AttendanceStatus;
  recordedBy: string;
  recordedAt: string;
  distanceMeters?: number;
  latitude?: number;
  longitude?: number;
  note?: string;
  verificationMethod?: 'qr' | 'sandi' | 'guru' | 'admin';
  editedByAdmin?: boolean;
  lateMinutes?: number;
}

export interface QrAttendanceSession {
  scheduleId: string;
  date: string; // YYYY-MM-DD
  code: string; // 6-char random rotating sandi/code
  qrPayload: string;
  issuedAt: number;
  expiresAt: number;
}

export interface LeaveRequest {
  id: string;
  nis: string;
  category: LeaveCategory;
  date: string; // YYYY-MM-DD
  durationDays: number;
  reason: string;
  attachmentName?: string;
  attachmentPath?: string;
  status: LeaveStatus;
  decisionReason?: string;
  approverId?: string;
  approverName?: string;
  exitTime?: string; // HH:mm for Izin Keluar
  returnTime?: string; // HH:mm recorded by Guru Piket
  createdAt: string;
  updatedAt: string;
}

export interface CounselingRecord {
  id: string;
  nis: string;
  teacherId: string;
  teacherName: string;
  date: string; // YYYY-MM-DD
  alpaCountAtTime: number;
  note: string;
  followUpAction: string;
  createdAt: string;
}

export interface NotificationItem {
  id: string;
  recipientUserId: string;
  title: string;
  message: string;
  type: 'alpa' | 'izin' | 'bk' | 'tugas' | 'presensi';
  read: boolean;
  createdAt: string;
}

export interface PretestQuestion {
  id: string;
  prompt: string;
  options: string[];
  correctIndex: number;
}

export interface LearningTask {
  id: string;
  type: TaskType;
  title: string;
  subject: string;
  classId: string; // 'ALL' or specific classId
  description: string;
  deadline: string; // ISO date or YYYY-MM-DDTHH:mm
  durationMinutes?: number; // Countdown timer duration for pretest
  sourceMaterialName?: string; // Optional uploaded file name used to generate questions
  createdByUserId: string;
  createdByName: string;
  createdByRole: UserRole;
  attachmentName?: string;
  questions?: PretestQuestion[];
  createdAt: string;
}

export interface TaskSubmission {
  id: string;
  taskId: string;
  nis: string;
  studentName: string;
  className: string;
  fileName?: string;
  filePath?: string;
  note?: string;
  answers?: number[];
  score?: number;
  totalQuestions?: number;
  violationCount?: number;
  violationLog?: string[];
  elapsedSeconds?: number;
  teacherFeedback?: string;
  status: 'Terkumpul' | 'Dinilai' | 'Terlambat';
  submittedAt: string;
}

export interface PasswordResetRequest {
  id: string;
  identifier: string;
  roleHint?: string;
  note?: string;
  status: 'Menunggu' | 'Selesai';
  requestedAt: string;
  resolvedAt?: string;
}

export interface BrandingAssetBlob {
  mimeType: string;
  base64: string;
}

export interface SchoolDatabase {
  settings: SchoolGeofenceSettings;
  brandingAssets?: Record<string, BrandingAssetBlob>;
  users: UserAccount[];
  classes: Classroom[];
  students: StudentRecord[];
  parents: ParentRecord[];
  teachers: TeacherRecord[];
  schedules: ScheduleItem[];
  attendances: AttendanceRecord[];
  leaves: LeaveRequest[];
  counselings: CounselingRecord[];
  notifications: NotificationItem[];
  announcements: AnnouncementItem[];
  tasks: LearningTask[];
  submissions: TaskSubmission[];
  passwordResetRequests?: PasswordResetRequest[];
}
