#!/usr/bin/env bash
# Checks the boundaries in ARCHITECTURE.md by searching the source.
#
# Run it from anywhere: npm run check:architecture (or bash scripts/check-architecture.sh).
# It prints one line per break, "RULE file:line: what: the code", and exits 1
# if there is any. It also exits 1, never 0, when a file or folder it needs is
# missing or a search itself fails, so a broken check can't look like a clean one.
#
# What it CANNOT catch (a search reads text, not meaning):
#   - the same thing done another way: a transaction opened by a helper with
#     another name, a query built from pieces, an import through a re-export or a dynamic import() with a computed path;
#   - whether a query or a row-level security policy is correct (the
#     isolation tests check that);
#   - a secret logged or returned by mistake (the redaction tests check that);
#   - anything outside src/ and widgets/ (scripts, tests, migrations).
# Comment lines (starting with //, /* or *) are skipped, so a rule can be
# explained in a comment next to the code it governs.

set -u
cd "$(dirname "$0")/.." || { echo "check-architecture: can't find the step folder"; exit 1; }

FAIL=0
broken() { echo "$1"; FAIL=1; }

# Every path a rule depends on. A missing one means a rule can't be checked.
for path in src src/db/tenant.ts src/db/client.ts src/tenant src/progress.ts src/marking src/billing \
            src/auth src/auth/index.ts src/confirm.ts src/tools src/tools/errors.ts \
            widgets cloudflare.config.ts .dev.vars.example; do
  [ -e "$path" ] || broken "SETUP $path is missing, so the rules that need it can't be checked"
done
[ "$FAIL" -eq 0 ] || { echo "Architecture check could not run."; exit 1; }

# search RULE "what" PATTERN ALLOWED_FILES PATH...
# Reports every code line matching PATTERN in the .ts and .tsx files under
# PATH, except in files matching the ALLOWED_FILES regex ('^$' allows none).
# Lines that match the optional EXCLUDE regex are fine too:
#   EXCLUDE='...' search ...
search() {
  local rule="$1" what="$2" pattern="$3" allowed="$4"; shift 4
  local out rc line file rest num code
  out=$(grep -rnE --include='*.ts' --include='*.tsx' -e "$pattern" "$@" 2>&1); rc=$?
  if [ "$rc" -gt 1 ]; then broken "$rule the search itself failed: $out"; return; fi
  [ "$rc" -eq 1 ] && return
  while IFS= read -r line; do
    file="${line%%:*}"; rest="${line#*:}"; num="${rest%%:*}"; code="${rest#*:}"
    printf '%s' "$code" | grep -qE '^[[:space:]]*(//|/\*|\*)' && continue
    printf '%s' "$file" | grep -qE "$allowed" && continue
    [ -n "${EXCLUDE:-}" ] && printf '%s' "$code" | grep -qE "$EXCLUDE" && continue
    broken "$rule $file:$num: $what: $(printf '%s' "$code" | sed -E 's/^[[:space:]]+//' | cut -c1-140)"
  done <<< "$out"
}

FROM="from[[:space:]]+[\"']"   # the start of an import's "from '...'"

# R1a. Only src/db/tenant.ts opens a transaction or says who is asking.
search R1a "opens, ends or undoes a transaction" "query\([[:space:]]*[\"'\`](BEGIN|COMMIT|ROLLBACK)" '^src/db/tenant\.ts$' src
search R1a "sets a database setting (the org or person)" "set_config" '^src/db/tenant\.ts$' src

# R1b. Only src/db/client.ts imports pg at run time; type-only imports are fine.
EXCLUDE='^import[[:space:]]+type[[:space:]]' \
  search R1b "imports the database driver" "${FROM}pg[\"']|require\([\"']pg[\"']\)|import\([\"']pg[\"']\)" '^src/db/client\.ts$' src widgets

# R1c. Only settle.ts gives or ends a paid plan.
search R1c "gives or ends a paid plan" "\b(add_pass|add_seats|undo_payment)\b" '^src/billing/settle\.ts$' src

# R2. No KV, Durable Object, queue or Workflow yet, so no name can lack its org.
search R2 "adds a store that needs a naming rule first" "(bindings|exports)\.(kv|durableObject|queue|workflow)[A-Za-z]*\(" '^$' cloudflare.config.ts

# R3a. Each secret is read only in its own file; a new secret needs an owner here.
secret_owner() {
  case "$1" in
    BETTER_AUTH_SECRET|GOOGLE_CLIENT_ID|GOOGLE_CLIENT_SECRET) echo '^src/auth/index\.ts$' ;;
    CONFIRM_STATE_KEY)  echo '^src/confirm\.ts$' ;;
    SAFEPAY_*)          echo '^src/billing/safepay\.ts$' ;;
    *) echo "" ;;
  esac
}
names=$(grep -E '^[A-Z][A-Z0-9_]*=' .dev.vars.example | cut -d= -f1)
[ -n "$names" ] || broken "R3a found no secret names in .dev.vars.example, so the search must be broken"
for name in $names; do
  owner=$(secret_owner "$name")
  if [ -z "$owner" ]; then
    broken "R3a .dev.vars.example: secret $name has no owning file in ARCHITECTURE.md R3 and this script"
    continue
  fi
  search R3a "reads the secret $name" "\b$name\b" "$owner" src widgets
done

# R3b. Only src/db/client.ts reads a connection string or env by a variable name.
search R3b "reads a database connection string" "connectionString" '^src/db/client\.ts$' src widgets
search R3b "reads env by a name held in a variable" "\benv\[|\benv[[:space:]]+as[[:space:]][^;]*\)\[" '^src/db/client\.ts$' src

# R4a. Only src/db/tenant.ts imports src/db/client.ts.
search R4a "imports the database client directly" "${FROM}[^\"']*db/client[\"']" '^$' src
search R4a "imports the database client directly" "${FROM}\./client[\"']" '^src/db/tenant\.ts$' src/db

# R4b. widgets/ imports only React, the MCP Apps SDK and widgets/ files.
out=$(grep -rnE --include='*.ts' --include='*.tsx' "${FROM}[^\"']+[\"']" widgets 2>&1); rc=$?
if [ "$rc" -gt 1 ]; then broken "R4b the search itself failed: $out"
elif [ "$rc" -eq 1 ]; then broken "R4b found no imports in widgets/, so the search must be broken"
else
  while IFS= read -r line; do
    file="${line%%:*}"; rest="${line#*:}"; num="${rest%%:*}"
    spec=$(printf '%s' "$rest" | sed -E "s/.*from[[:space:]]+[\"']([^\"']+)[\"'].*/\1/")
    case "$spec" in
      react|react-dom/client|@modelcontextprotocol/ext-apps|@modelcontextprotocol/ext-apps/react) ;;
      ../../src/*|../../../*) broken "R4b $file:$num: a widget imports server code: $spec" ;;
      ./*|../*) ;;
      *) broken "R4b $file:$num: a widget imports a package outside its allowed list: $spec" ;;
    esac
  done <<< "$out"
fi

# R4c. src/auth/ imports only src/auth/ (and packages).
search R4c "sign-in code imports from outside src/auth" "${FROM}\.\./" '^$' src/auth

# R4d. src/tenant/ imports only src/tenant/ and src/auth/.
EXCLUDE="${FROM}\.\./auth/" \
  search R4d "the tenant module imports from outside tenant and auth" "${FROM}\.\./" '^$' src/tenant

# R4e. Business logic never imports a tool (except tools/errors), the UI or the server.
EXCLUDE="${FROM}\.\./tools/errors[\"']" \
  search R4e "business logic imports a tool, the UI or the server" "${FROM}\.\./(ui/|server[\"']|tools/)" '^$' \
  src/db src/marking src/billing
EXCLUDE="${FROM}\./tools/errors[\"']" \
  search R4e "business logic imports a tool, the UI or the server" "${FROM}\./(ui/|server[\"']|tools/)" '^$' src/progress.ts

# R4f. No org or user ID in a tool's input. (An output field may be called
# something like user_id only outside these files.)
search R4f "a tool schema takes an org or user ID" "\b(orgId|userId|org_id|user_id|companyId)[[:space:]]*:[[:space:]]*z\." '^$' \
  src/tools src/progress.ts

if [ "$FAIL" -ne 0 ]; then
  echo "Architecture check failed. Each rule is explained in ARCHITECTURE.md."
  exit 1
fi
echo "Architecture check passed: R1a-c, R2, R3a-b, R4a-f."
