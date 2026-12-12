# SIAKAD Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. Every admin workspace root `/admins/{adminId}` and its subcollections (`/portal_settings`, `/portal_users`, `/parents`, `/classes`, `/teachers`, `/students`, `/schedules`, `/announcements`, `/tasks`, `/attendances`) can ONLY be read or written by the verified Google owner whose `request.auth.uid == adminId` and `request.auth.token.email_verified == true`.
2. Subcollection access enforces the Master Gate (`exists(/databases/$(database)/documents/admins/$(adminId))` and `get(/databases/$(database)/documents/admins/$(adminId)).data.ownerUid == request.auth.uid`).
3. All document IDs (`adminId`, `settingId`, `portalUserId`, `parentId`, `classId`, `teacherId`, `studentId`, `scheduleId`, `announcementId`, `taskId`, `attendanceId`) must match `^[a-zA-Z0-9_\-]+$` with length `1..128` on single-document operations (`get`, `create`, `update`, `delete`).
4. Every `create` enforces `hasAll` + `hasOnly` key allowlists, strict data types, `.size()` bounds on all strings, `ownerUid == request.auth.uid`, and `createdAt == request.time && updatedAt == request.time`.
5. Every `update` validates the full entity via `isValid[Entity](incoming())`, uses explicit `affectedKeys().hasOnly(...)` allowlists, forbids mutating `createdAt` or `ownerUid`, and mandates `updatedAt == request.time`.
6. No base64 binary blobs, serialized oversized JSON blobs, or plaintext passwords are accepted in Firestore (`logoUrl` / `heroBackgroundUrl` bounded `<= 500`, `questions` array bounded `<= 50`, `childNisList` bounded `<= 20`, and `/portal_users` only stores salted scrypt `passwordHash` matching `^[0-9a-fA-F]{32}:[0-9a-fA-F]{128}$`).

## 2. The "Dirty Dozen" Attack Payloads (All Must Return PERMISSION_DENIED)
1. **Unauthenticated read on `/admins/uid1/students/20261001`**: `{ auth: null, op: "get" }` -> Rejected (no auth).
2. **Cross-tenant read/write (`/admins/uid1/teachers/g1` as `uid2`)**: `{ auth: { uid: "uid2", email_verified: true }, op: "get" }` -> Rejected (`request.auth.uid != adminId`).
3. **Unverified email spoof**: `{ auth: { uid: "uid1", email_verified: false }, op: "create", path: "/admins/uid1" }` -> Rejected (`email_verified != true`).
4. **Shadow field injection on `/admins/uid1/classes/c1`**: `{ id: "c1", name: "XII RPL 1", homeroomTeacherId: "", ownerUid: "uid1", createdAt: "<serverTime>", updatedAt: "<serverTime>", isSuperAdmin: true }` -> Rejected (`hasOnly` check).
5. **Identity spoofing (`ownerUid` mismatch)**: `{ id: "c1", name: "XII RPL 1", homeroomTeacherId: "", ownerUid: "someone-else", createdAt: "<serverTime>", updatedAt: "<serverTime>" }` -> Rejected (`ownerUid != request.auth.uid`).
6. **Client-forged timestamp on create**: `{ id: "c1", name: "XII RPL 1", homeroomTeacherId: "", ownerUid: "uid1", createdAt: "2020-01-01T00:00:00Z", updatedAt: "<serverTime>" }` -> Rejected (`createdAt != request.time`).
7. **Mutating immutable `createdAt` on update**: `{ createdAt: "<newTime>", updatedAt: "<serverTime>", name: "XII RPL 2" }` -> Rejected (`affectedKeys().hasOnly` + immutability check).
8. **Mutating immutable `ownerUid` on update**: `{ ownerUid: "attacker", updatedAt: "<serverTime>", name: "XII RPL 2" }` -> Rejected (`ownerUid != existing().ownerUid`).
9. **Resource poisoning (>500 chars `logoUrl` or 1MB `name`)**: `{ id: "c1", name: "A".repeat(2000), homeroomTeacherId: "", ownerUid: "uid1", createdAt: "<serverTime>", updatedAt: "<serverTime>" }` -> Rejected (`name.size() <= 100`).
10. **Path variable ID poisoning**: `setDoc(doc(db, "admins/uid1/classes", "bad/../../id"), ...)` or overly long `1500`-char ID -> Rejected (`!isValidId(classId)`).
11. **Unbounded `questions` array on `/admins/uid1/tasks/t1` (>50 items)**: `{ ..., questions: [51 items] }` -> Rejected (`questions.size() <= 50`).
12. **Blanket `list` scrape on `/admins` or cross-tenant `/admins/uid1/students`**: `getDocs(collection(db, "admins"))` or `getDocs(collection(db, "admins/uid1/students"))` as `uid2` -> Rejected (`allow list: if false` on `/admins`, and `request.auth.uid == adminId` on subcollections).
