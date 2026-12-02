-- 0105: «الملاك» → «المؤجرين» in the default Arabic names of the agency accounts (owner request, 3 Dec 2026).
--
-- Renames only an account still carrying the template's old name, so a name the
-- account holder edited is left alone. Names only: no code, balance or line moves.
-- Idempotent (applied at boot by bootstrap.ts on every start; a second run matches nothing).

update accounts a set name_ar = v.new_name, updated_at = now()
  from (values
    ('1122', 'ذمم المستأجرين – عقارات مُدارة لحساب الملاك', 'ذمم المستأجرين – عقارات مُدارة لحساب المؤجرين'),
    ('1123', 'ذمم الملاك المدينة', 'ذمم المؤجرين المدينة'),
    ('2120', 'مستحقات الملاك', 'مستحقات المؤجرين'),
    ('2121', 'مستحقات الملاك – إيجارات محصّلة', 'مستحقات المؤجرين – إيجارات محصّلة'),
    ('2122', 'حصة الملاك من إيجارات غير محصّلة', 'حصة المؤجرين من إيجارات غير محصّلة')
  ) as v(code, old_name, new_name)
 where a.code = v.code and a.name_ar = v.old_name;
