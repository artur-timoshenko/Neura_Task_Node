-- Designer work schedule: one row per day off. Designers read only their own;
-- admins manage everyone, teamleads manage their team members.
CREATE TABLE IF NOT EXISTS public.designer_days_off (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  day date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, day)
);
ALTER TABLE public.designer_days_off ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.designer_days_off FROM anon;
GRANT SELECT, INSERT, DELETE ON public.designer_days_off TO authenticated;
GRANT ALL ON public.designer_days_off TO service_role;

DROP POLICY IF EXISTS "Read own or managed days off" ON public.designer_days_off;
CREATE POLICY "Read own or managed days off" ON public.designer_days_off FOR SELECT TO authenticated
USING (
  user_id = (SELECT auth.uid())
  OR (SELECT private.has_role((SELECT auth.uid()), 'admin'::public.app_role))
  OR private.is_teamlead_of((SELECT auth.uid()), user_id)
);
DROP POLICY IF EXISTS "Add managed days off" ON public.designer_days_off;
CREATE POLICY "Add managed days off" ON public.designer_days_off FOR INSERT TO authenticated
WITH CHECK (
  (SELECT private.has_role((SELECT auth.uid()), 'admin'::public.app_role))
  OR private.is_teamlead_of((SELECT auth.uid()), user_id)
);
DROP POLICY IF EXISTS "Remove managed days off" ON public.designer_days_off;
CREATE POLICY "Remove managed days off" ON public.designer_days_off FOR DELETE TO authenticated
USING (
  (SELECT private.has_role((SELECT auth.uid()), 'admin'::public.app_role))
  OR private.is_teamlead_of((SELECT auth.uid()), user_id)
);
-- Banned users get nothing, same as every other table.
DROP POLICY IF EXISTS hub_active_user ON public.designer_days_off;
CREATE POLICY hub_active_user ON public.designer_days_off AS RESTRICTIVE FOR ALL TO authenticated
USING ((SELECT private.hub_user_enabled())) WITH CHECK ((SELECT private.hub_user_enabled()));

NOTIFY pgrst, 'reload schema';
