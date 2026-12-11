import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateDistanceMeters,
  checkSchoolRadius,
  canTeacherEditAttendance,
  validateLeaveSubmission,
  countMonthlyAlpa,
  needsBkCounseling,
  computeStudentAttendanceSummary,
  gradePretest,
  isAssignmentLate,
  QR_ROTATION_INTERVAL_MS,
  generateRandomAccessCode,
  buildQrPayload,
  parseQrPayload,
  verifyQrOrCodeInput,
  isHexColor,
  isUsableMapsApiKey,
  formatTimerSeconds,
  computePretestRemainingSeconds,
  parseGeminiQuestionsPayload,
  sanitizePlainText,
  checkAttendanceScheduleTime,
} from './domain.ts';
import type { AttendanceRecord, PretestQuestion, QrAttendanceSession } from './types.ts';

test('calculateDistanceMeters computes accurate distance and detects boundary', () => {
  const schoolLat = -7.7872;
  const schoolLon = 110.4085;

  const sameSpot = calculateDistanceMeters(schoolLat, schoolLon, schoolLat, schoolLon);
  assert.equal(sameSpot, 0);

  // ~111m north
  const nearby = checkSchoolRadius(-7.7862, schoolLon, {
    latitude: schoolLat,
    longitude: schoolLon,
    radiusMeters: 150,
  });
  assert.equal(nearby.withinRadius, true);
  assert.ok(nearby.distanceMeters > 90 && nearby.distanceMeters < 130);

  // ~555m away
  const farAway = checkSchoolRadius(-7.7822, schoolLon, {
    latitude: schoolLat,
    longitude: schoolLon,
    radiusMeters: 150,
  });
  assert.equal(farAway.withinRadius, false);
  assert.ok(farAway.distanceMeters > 500);
});

test('canTeacherEditAttendance enforces same-day 23:59 deadline', () => {
  const now = new Date(2026, 11, 7, 23, 55, 0); // Dec 7, 2026 23:55 local
  assert.equal(canTeacherEditAttendance('2026-12-07', now), true);
  assert.equal(canTeacherEditAttendance('2026-12-06', now), false);
});

test('validateLeaveSubmission enforces medical certificate for sick leave > 2 days', () => {
  const twoDaysNoDoc = validateLeaveSubmission({
    category: 'Sakit',
    durationDays: 2,
    reason: 'Demam tinggi sejak pagi',
    hasAttachment: false,
  });
  assert.equal(twoDaysNoDoc.valid, true);

  const threeDaysNoDoc = validateLeaveSubmission({
    category: 'Sakit',
    durationDays: 3,
    reason: 'Rawat jalan demam berdarah',
    hasAttachment: false,
  });
  assert.equal(threeDaysNoDoc.valid, false);

  const threeDaysWithDoc = validateLeaveSubmission({
    category: 'Sakit',
    durationDays: 3,
    reason: 'Rawat jalan demam berdarah',
    hasAttachment: true,
  });
  assert.equal(threeDaysWithDoc.valid, true);
});

test('BK counseling alert triggers at >= 3 Alpa in a month', () => {
  const records: AttendanceRecord[] = [
    { id: '1', nis: '20261002', scheduleId: 'j1', date: '2026-12-01', status: 'Alpa', recordedBy: 'g1', recordedAt: '' },
    { id: '2', nis: '20261002', scheduleId: 'j1', date: '2026-12-03', status: 'Alpa', recordedBy: 'g1', recordedAt: '' },
    { id: '3', nis: '20261002', scheduleId: 'j1', date: '2026-12-05', status: 'Hadir', recordedBy: 'g1', recordedAt: '' },
    { id: '4', nis: '20261002', scheduleId: 'j1', date: '2026-11-28', status: 'Alpa', recordedBy: 'g1', recordedAt: '' },
  ];

  assert.equal(countMonthlyAlpa(records, '20261002', '2026-12'), 2);
  assert.equal(needsBkCounseling(records, '20261002', '2026-12'), false);

  records.push({
    id: '5',
    nis: '20261002',
    scheduleId: 'j2',
    date: '2026-12-06',
    status: 'Alpa',
    recordedBy: 'g1',
    recordedAt: '',
  });
  assert.equal(countMonthlyAlpa(records, '20261002', '2026-12'), 3);
  assert.equal(needsBkCounseling(records, '20261002', '2026-12'), true);

  const summary = computeStudentAttendanceSummary(records, '20261002', '2026-12');
  assert.equal(summary.hadir, 1);
  assert.equal(summary.alpa, 3);
  assert.equal(summary.attendanceRate, 25);
});

test('gradePretest and isAssignmentLate compute accurate results', () => {
  const questions: PretestQuestion[] = [
    { id: 'q1', prompt: 'Q1', options: ['A', 'B', 'C', 'D'], correctIndex: 1 },
    { id: 'q2', prompt: 'Q2', options: ['A', 'B', 'C', 'D'], correctIndex: 0 },
    { id: 'q3', prompt: 'Q3', options: ['A', 'B', 'C', 'D'], correctIndex: 3 },
  ];
  const graded = gradePretest(questions, [1, 2, 3]);
  assert.equal(graded.correctCount, 2);
  assert.equal(graded.score, 67);

  assert.equal(isAssignmentLate('2026-12-10T23:59:00', '2026-12-09T14:00:00'), false);
  assert.equal(isAssignmentLate('2026-12-10T23:59:00', '2026-12-11T00:01:00'), true);
});

test('30-second QR & Sandi session enforces code generation, method detection, and 30s expiry', () => {
  const c1 = generateRandomAccessCode(6);
  const c2 = generateRandomAccessCode(6);
  assert.equal(c1.length, 6);
  assert.equal(c2.length, 6);
  assert.match(c1, /^[A-Z2-9]{6}$/);

  const payload = buildQrPayload('j1', '2026-12-07', c1, 'sig123');
  const parsed = parseQrPayload(payload);
  assert.deepEqual(parsed, {
    scheduleId: 'j1',
    date: '2026-12-07',
    code: c1,
    signature: 'sig123',
  });

  const issuedAt = 1_700_000_000_000;
  const session: QrAttendanceSession = {
    scheduleId: 'j1',
    date: '2026-12-07',
    code: c1,
    qrPayload: payload,
    issuedAt,
    expiresAt: issuedAt + QR_ROTATION_INTERVAL_MS,
  };

  // Empty or inactive session rejected
  assert.equal(verifyQrOrCodeInput(undefined, { scheduleId: 'j1', date: '2026-12-07', qrOrCode: c1 }, issuedAt + 1000).valid, false);
  assert.equal(verifyQrOrCodeInput(session, { scheduleId: 'j1', date: '2026-12-07', qrOrCode: '   ' }, issuedAt + 1000).valid, false);

  // Valid Sandi (case-insensitive) within 30s
  const sandiOk = verifyQrOrCodeInput(session, { scheduleId: 'j1', date: '2026-12-07', qrOrCode: c1.toLowerCase() }, issuedAt + 15_000);
  assert.equal(sandiOk.valid, true);
  assert.equal(sandiOk.method, 'sandi');

  // Valid QR payload within 30s
  const qrOk = verifyQrOrCodeInput(session, { scheduleId: 'j1', date: '2026-12-07', qrOrCode: payload }, issuedAt + 29_999);
  assert.equal(qrOk.valid, true);
  assert.equal(qrOk.method, 'qr');

  // Wrong code or mismatched schedule rejected
  assert.equal(verifyQrOrCodeInput(session, { scheduleId: 'j1', date: '2026-12-07', qrOrCode: 'ZZZZZZ' }, issuedAt + 5000).valid, false);
  assert.equal(verifyQrOrCodeInput(session, { scheduleId: 'j2', date: '2026-12-07', qrOrCode: payload }, issuedAt + 5000).valid, false);

  // Expired after 30 seconds
  const expiredSandi = verifyQrOrCodeInput(session, { scheduleId: 'j1', date: '2026-12-07', qrOrCode: c1 }, issuedAt + 30_001);
  assert.equal(expiredSandi.valid, false);
  const expiredQr = verifyQrOrCodeInput(session, { scheduleId: 'j1', date: '2026-12-07', qrOrCode: payload }, issuedAt + 30_001);
  assert.equal(expiredQr.valid, false);
});

test('pretest timer helpers, hex color validator, and Gemini question parser work reliably', () => {
  assert.equal(isHexColor('#1D4ED8'), true);
  assert.equal(isHexColor('#0f2a4a'), true);
  assert.equal(isHexColor('blue'), false);
  assert.equal(isHexColor('#12345'), false);

  assert.equal(formatTimerSeconds(0), '00:00');
  assert.equal(formatTimerSeconds(65), '01:05');
  assert.equal(formatTimerSeconds(3661), '01:01:01');

  const startMs = 1_700_000_000_000;
  assert.equal(computePretestRemainingSeconds(startMs, 10, startMs), 600);
  assert.equal(computePretestRemainingSeconds(startMs, 10, startMs + 595_000), 5);
  assert.equal(computePretestRemainingSeconds(startMs, 10, startMs + 700_000), 0);

  const parsed = parseGeminiQuestionsPayload(
    '```json\n{"titleSuggestion":"Pre-test Basis Data","questions":[{"prompt":"Apa kepanjangan SQL?","options":["Structured Query Language","Simple Query Logic","Server Queue Link","System Query Layer"],"correctIndex":0},{"prompt":"Primary key bersifat?","options":["Unik","Duplikat"],"correctIndex":99}]}\n```',
  );
  assert.equal(parsed.titleSuggestion, 'Pre-test Basis Data');
  assert.equal(parsed.questions.length, 2);
  assert.equal(parsed.questions[0]!.id, 'q1');
  assert.equal(parsed.questions[1]!.options.length, 4);
  assert.equal(parsed.questions[1]!.correctIndex, 3);

  assert.throws(() => parseGeminiQuestionsPayload('not json'));
  assert.throws(() => parseGeminiQuestionsPayload('{"questions":[]}'));
});

test('sanitizePlainText removes script/HTML/XSS payloads and preserves safe text', () => {
  assert.equal(sanitizePlainText('  <script>alert(1)</script>Budi Santoso  '), 'Budi Santoso');
  assert.equal(sanitizePlainText('<b>Demam</b> tinggi &amp; batuk'), 'Demam tinggi &amp; batuk');
  assert.equal(sanitizePlainText('javascript:alert(1) izin keluar'), 'alert(1) izin keluar');
  assert.equal(sanitizePlainText(12345 as unknown), '');
  assert.equal(sanitizePlainText('abcdef', 4), 'abcd');
});

test('checkAttendanceScheduleTime detects on-time, grace period, and late check-ins', () => {
  // 07:40 WIB (UTC 00:40) is within 15m grace of 07:30 - 09:00
  const onTimeDate = new Date('2026-12-07T00:40:00Z');
  const onTimeRes = checkAttendanceScheduleTime('07:30 - 09:00', onTimeDate, 'Asia/Jakarta', 15);
  assert.equal(onTimeRes.serverTimeFormatted, '07:40');
  assert.equal(onTimeRes.isLate, false);
  assert.equal(onTimeRes.lateMinutes, 0);

  // 08:00 WIB (UTC 01:00) is 30m after 07:30 -> late
  const lateDate = new Date('2026-12-07T01:00:00Z');
  const lateRes = checkAttendanceScheduleTime('07:30 - 09:00', lateDate, 'Asia/Jakarta', 15);
  assert.equal(lateRes.serverTimeFormatted, '08:00');
  assert.equal(lateRes.isLate, true);
  assert.equal(lateRes.lateMinutes, 30);
});

test('isUsableMapsApiKey rejects placeholders, empty, and malformed keys while accepting real key formats', () => {
  assert.equal(isUsableMapsApiKey(''), false);
  assert.equal(isUsableMapsApiKey('   '), false);
  assert.equal(isUsableMapsApiKey(undefined), false);
  assert.equal(isUsableMapsApiKey('MY_GOOGLE_MAPS_API_KEY'), false);
  assert.equal(isUsableMapsApiKey('YOUR_API_KEY_HERE_12345'), false);
  assert.equal(isUsableMapsApiKey('<GOOGLE_MAPS_KEY>'), false);
  assert.equal(isUsableMapsApiKey('${VITE_GOOGLE_MAPS_API_KEY}'), false);
  assert.equal(isUsableMapsApiKey('shortkey'), false);
  assert.equal(isUsableMapsApiKey('AIzaSyD_invalid space_1234567890'), false);
  assert.equal(isUsableMapsApiKey('AIzaSyD9aBcDefGhIjKlMnOpQrStUvWxYz12345'), true);
});

