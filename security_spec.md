# Donut Firestore Security Specification

## Data Invariants
1. Default-deny catch-all at `/databases/{database}/documents/{document=**}`.
2. Operator profiles at `/users/{userId}` contain PII (`email`) and are readable and writable exclusively by the matching verified owner (`request.auth.uid == userId && request.auth.token.email_verified == true`) or a verified admin.
3. Support tickets at `/supportTickets/{ticketId}` must always bind `ownerId == request.auth.uid` on creation, preserve `ownerId`, `ticketCode`, `ownerEmail`, and `createdAt` immutably on update, lock updates once `status == 'Resolved'`, and restrict `list` queries via `resource.data.ownerId == request.auth.uid`.
4. Every string field enforces strict `.size()` bounds matching `firebase-blueprint.json`, every document ID passes `isValidId()`, and timestamps require `request.time`.

## Dirty Dozen Payloads (Must Return PERMISSION_DENIED)
1. Unauthenticated read of `/users/u1`.
2. Authenticated user `u2` attempting `get` on `/users/u1` (PII isolation).
3. Unverified email user (`email_verified: false`) attempting to create `/users/u1` or `/supportTickets/t1`.
4. Shadow field injection: creating `/users/u1` with extra field `isAdmin: true`.
5. Identity spoofing: user `u1` creating `/supportTickets/t1` with `ownerId: "u2"`.
6. Timestamp spoofing: creating `/supportTickets/t1` with client-supplied `createdAt != request.time`.
7. Oversized subject (>160 chars) or details (>4000 chars) in `/supportTickets/t1`.
8. Invalid document ID containing whitespace or >128 chars (`/supportTickets/bad id!`).
9. State shortcutting: creating `/supportTickets/t1` with `status: "Resolved"` instead of `"Open"`.
10. Terminal state mutation: updating `/supportTickets/t1` after `status == "Resolved"`.
11. Immutable field tampering: updating `ownerId` or `createdAt` on `/supportTickets/t1`.
12. Unscoped collection scrape: `list` on `/supportTickets` without filtering `ownerId == request.auth.uid`.
