// One place that defines what "the same email" means. Used for sign-up,
// login, and the sign-up allowlist, so they can never disagree.
//   NFKC  turns compatibility look-alikes into plain characters
//         (full-width "ｍｅ" → "me", ligature "ﬁ" → "fi")
//   trim  drops surrounding spaces
//   lower makes "Me@Example.com" and "me@example.com" the same
export const normalizeEmail = (raw) => raw.normalize("NFKC").trim().toLowerCase();
