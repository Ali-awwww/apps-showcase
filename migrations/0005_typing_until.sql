-- 0005_typing_until.sql — SPEC-TYPING-1.0.0 §3.2
-- Typing state rides the presence row: one column, no new table.
-- typing_until is ms-since-epoch; 0 = not typing. Rows older than the
-- 120 s presence timeout are already treated offline; the 1-day
-- presence cleanup sweeps leftovers.
ALTER TABLE presence ADD COLUMN typing_until INTEGER NOT NULL DEFAULT 0;
