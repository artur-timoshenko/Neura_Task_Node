-- Task type (Дип, Озвучка, Аватар...). Names and step-by-step instructions live in site_settings 'task_types'.
ALTER TABLE public.tasks ADD COLUMN IF NOT EXISTS task_type text;
