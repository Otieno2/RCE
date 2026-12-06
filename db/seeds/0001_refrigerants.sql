-- Reference data. GWP values are IPCC AR4 (AIM Act exchange values). VERIFY V-7
-- against 40 CFR 84 Subpart C before production use.
insert into refrigerants (code, name, is_blend, gwp_ar4, contains_hfc, is_ods, ashrae_class) values
  ('R-410A', 'R-410A', true, 2088.0, true, false, 'A1'),
  ('R-134a', 'R-134a', false, 1430.0, true, false, 'A1'),
  ('R-404A', 'R-404A', true, 3922.0, true, false, 'A1'),
  ('R-407C', 'R-407C', true, 1774.0, true, false, 'A1'),
  ('R-448A', 'R-448A', true, 1273.0, true, false, 'A1'),
  ('R-449A', 'R-449A', true, 1282.0, true, false, 'A1'),
  ('R-32',   'R-32',   false, 675.0,  true, false, 'A2L');
