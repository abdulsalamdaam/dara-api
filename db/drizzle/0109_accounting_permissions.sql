-- Accounting has its own permission keys (accounting.view / write / approve /
-- settings). Before, what an employee could do there was derived from reports,
-- invoices and expenses keys. System roles get the new keys from the presets at
-- boot; this gives a custom (company) role exactly what it could already do.
-- Runs ONCE (marker row): running again would hand back a key someone removed.
CREATE TABLE IF NOT EXISTS one_time_backfills (
  key    text PRIMARY KEY,
  ran_at timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  INSERT INTO one_time_backfills (key) VALUES ('0109_accounting_permissions') ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN; END IF;

  UPDATE roles r
     SET permissions = (
           SELECT jsonb_agg(DISTINCT p) FROM (
             SELECT jsonb_array_elements_text(r.permissions) AS p
             UNION ALL SELECT 'accounting.view'
               WHERE r.permissions ? 'reports.view' AND r.permissions ?| array['payments.view', 'invoices.view']
             UNION ALL SELECT 'accounting.write'
               WHERE r.permissions ?& array['invoices.write', 'expenses.write']
             UNION ALL SELECT 'accounting.approve'
               WHERE r.permissions ?& array['expenses.approve', 'invoices.write']
             UNION ALL SELECT 'accounting.settings'
               WHERE r.permissions ?& array['invoices.delete', 'expenses.approve', 'payments.write']
           ) x),
         updated_at = now()
   WHERE r.company_id IS NOT NULL OR NOT r.is_system;
END $$;
