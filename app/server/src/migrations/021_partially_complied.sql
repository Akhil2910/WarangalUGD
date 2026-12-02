-- 021: indicator results are Complied / Partially complied / Not complied / Not applicable.
-- The stored values 'pass' (Complied), 'fail' (Not complied) and 'na' (Not applicable) stay as they are;
-- this only widens the allowed values with 'partial' (Partially complied). No data is changed.

ALTER TABLE reform_reports DROP CONSTRAINT IF EXISTS reform_reports_result_check;
ALTER TABLE reform_reports ADD CONSTRAINT reform_reports_result_check CHECK (result IN ('pass', 'partial', 'fail', 'na'));

ALTER TABLE work_reports DROP CONSTRAINT IF EXISTS work_reports_result_check;
ALTER TABLE work_reports ADD CONSTRAINT work_reports_result_check CHECK (result IN ('pass', 'partial', 'fail', 'na'));
