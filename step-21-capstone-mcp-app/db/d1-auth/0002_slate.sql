-- One membership per person per org, so a role lookup can only find one row.
-- Each person's own org is created at their first sign-in (src/auth/options.ts).
CREATE UNIQUE INDEX member_one_per_org ON member (organizationId, userId);
