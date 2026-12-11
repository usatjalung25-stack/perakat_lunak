# SIAKAD Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. Every document across `/admins`, `/portal_settings`, `/classes`, `/teachers`, `/students`, `/schedules`, `/announcements`, `/tasks`, and `/attendances` can ONLY be read or written by a verified administrator (`request.auth != null && request.auth.token.email_verified == true && (request.auth.token.email == "sathyajaya124@gmail.com" || exists(/databases/$(database)/documents/admins/$(request.auth.uid)))`).
2. All document IDs (`adminId`, `settingId`, `classId`, `teacherId`, `studentId`, `scheduleId`, `announcementId`, `taskId`, `attendanceId`) must match `^[a-zA-Z0-9_\-]+$` with length `1..128` on single-document operations (`get`, `create`, `update`, `delete`).
3. Every `create` enforces `hasAll` + `hasOnly` key allowlists, strict data types, `.size()` bounds on all strings, `ownerUid == request.auth.uid`, and `createdAt == request.time && updatedAt == request.time`.
4. Every `update` validates the full entity via `isValid[Entity](incoming())`, uses explicit `affectedKeys().hasOnly(...)` allowlists, forbids mutating `createdAt` or `ownerUid`, and mandates `updatedAt == request.time`.
5. No base64 binary blobs or serialized JSON blobs are accepted in Firestore fields (`logoUrl` / `heroBackgroundUrl` bounded `<= 500`, `questions` array strictly bounded `<= 50` map elements).

## 2. The "Dirty Dozen" Attack Payloads (All Must Return PERMISSION_DENIED)
1. **Unauthenticated read on `/students/20261001`**: `{ auth: null, op: "get", path: "/students/20261001" }` -> Rejected (no auth).
2. **Non-admin signed-in user reading `/teachers/g1`**: `{ auth: { uid: "other", email: "user@example.com", email_verified: true }, op: "get" }` -> Rejected (`!isAdmin()`).
3. **Unverified admin email spoof**: `{ auth: { uid: "spoof", email: "sathyajaya124@gmail.com", email_verified: false }, op: "create", path: "/classes/c1" }` -> Rejected (`email_verified != true`).
4. **Shadow field injection on `/classes/c1`**: `{ id: "c1", name: "XII RPL 1", homeroomTeacherId: "", ownerUid: "<uid>", createdAt: "<serverTime>", updatedAt: "<serverTime>", isSuperAdmin: true }` -> Rejected (`hasOnly` check).
5. **Identity spoofing (`ownerUid` mismatch)**: `{ id: "c1", name: "XII RPL 1", homeroomTeacherId: "", ownerUid: "someone-else", createdAt: "<serverTime>", updatedAt: "<serverTime>" }` -> Rejected (`ownerUid != request.auth.uid`).
6. **Client-forged timestamp on create**: `{ id: "c1", name: "XII RPL 1", homeroomTeacherId: "", ownerUid: "<uid>", createdAt: "2020-01-01T00:00:00Z", updatedAt: "<serverTime>" }` -> Rejected (`createdAt != request.time`).
7. **Mutating immutable `createdAt` on update**: `{ createdAt: "<newTime>", updatedAt: "<serverTime>", name: "XII RPL 2" }` -> Rejected (`affectedKeys().hasOnly` + immutability check).
8. **Mutating immutable `ownerUid` on update**: `{ ownerUid: "attacker", updatedAt: "<serverTime>", name: "XII RPL 2" }` -> Rejected (`ownerUid != existing().ownerUid`).
9. **Resource poisoning (>500 chars `logoUrl` or 1MB `name`)**: `{ id: "c1", name: "A".repeat(2000), homeroomTeacherId: "", ownerUid: "<uid>", createdAt: "<serverTime>", updatedAt: "<serverTime>" }` -> Rejected (`name.size() <= 100`).
10. **Path variable ID poisoning**: `setDoc(doc(db, "classes", "bad/../../id"), ...)` or overly long `1500`-char ID -> Rejected (`!isValidId(classId)`).
11. **Unbounded `questions` array on `/tasks/t1` (>50 items)**: `{ ..., questions: [51 items] }` -> Rejected (`questions.size() <= 50`).
12. **Blanket `list` scrape by non-admin on `/students`**: `getDocs(collection(db, "students"))` as non-admin -> Rejected (`allow list: if isAdmin()`).
