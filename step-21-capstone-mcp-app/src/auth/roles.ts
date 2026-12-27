// Slate is for individual students (NOTES.md, section 4). There is one role.
//
// Each person gets a private org of their own at their first sign-in. It is the
// tenant: every row carries its ID, and nobody else is ever a member. Nobody
// sees that word; the app calls it their study space.
export const ROLES = ["student"] as const;
export type Role = (typeof ROLES)[number];

// The ID is worked out from the user's, so two first sign-ins at the same moment
// can't make two spaces.
export const personalOrgId = (userId: string): string => `org_${userId}`;
