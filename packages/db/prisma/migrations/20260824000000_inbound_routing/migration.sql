-- ===========================================================================
-- Inbound routing: resolving a call to a tenant before a tenant scope exists.
--
-- The answer webhook is handed a dialled number and nothing else. It has to turn that
-- into a business_id, and `phone_numbers` is a tenant table with RLS — so an unscoped
-- read returns zero rows, quietly, and every inbound call looks like a wrong number.
--
-- This is the same problem the `identity_*` policies solve for login, and it gets the
-- same shape of answer: a narrow, auditable exception rather than a role that bypasses
-- RLS. Two SECURITY DEFINER functions, each returning exactly the identifiers needed to
-- *open* a scope, and nothing else:
--
--   resolve_inbound_number(e164)  -> the tenant that answers this number
--   resolve_business_slug(slug)   -> the tenant behind /app/[businessSlug]
--
-- Why functions rather than a third permissive policy: a policy widens every query
-- against the table, including ones nobody has written yet. A function widens exactly one
-- query, with a fixed projection and a fixed predicate, and `search_path` pinned so it
-- cannot be redirected by a caller's own schema. If it later needs to return more, that
-- is a migration somebody reviews.
--
-- Both are STABLE, not VOLATILE, so the planner can cache them within a statement, and
-- neither returns anything a caller could not have learned by dialling the number.
-- ===========================================================================

CREATE OR REPLACE FUNCTION resolve_inbound_number(p_e164 text)
RETURNS TABLE (business_id uuid, e164 text, provider text, status text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT p.business_id, p.e164, p.provider::text, p.status::text
    FROM phone_numbers p
    JOIN businesses b ON b.id = p.business_id
   WHERE p.e164 = p_e164
     AND b.deleted_at IS NULL
   LIMIT 1;
$$;

COMMENT ON FUNCTION resolve_inbound_number(text) IS
  'Answer-path only: dialled number -> tenant. Runs as owner so RLS on phone_numbers '
  'does not hide the row before a scope can be opened. Returns one row, four columns.';

CREATE OR REPLACE FUNCTION resolve_business_slug(p_slug text)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT b.id FROM businesses b WHERE b.slug = p_slug AND b.deleted_at IS NULL LIMIT 1;
$$;

COMMENT ON FUNCTION resolve_business_slug(text) IS
  'Slug -> business id, so a scope can be opened for it. Returns an id and nothing else; '
  'every column of the row still requires the scope.';

-- The list of active numbers, for the mock provider''s /dev/call page. Returns only what
-- a person holding a phone book already knows, and only for live tenants.
CREATE OR REPLACE FUNCTION list_routable_numbers()
RETURNS TABLE (e164 text, name text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT p.e164, b.name
    FROM phone_numbers p
    JOIN businesses b ON b.id = p.business_id
   WHERE p.status = 'active' AND b.deleted_at IS NULL
   ORDER BY b.name;
$$;

COMMENT ON FUNCTION list_routable_numbers() IS
  'Development helper for /dev/call. Names and public numbers only.';

-- Executable by everybody who can connect; the functions are the grant.
GRANT EXECUTE ON FUNCTION resolve_inbound_number(text) TO PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_business_slug(text) TO PUBLIC;
GRANT EXECUTE ON FUNCTION list_routable_numbers() TO PUBLIC;
