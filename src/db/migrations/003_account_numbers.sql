-- Account number and user number at the broker (owner request, 2026-12-07). Both optional and
-- alphanumeric (Latin letters and digits); the app validates the format, the CHECK is a backstop
-- for the SQL console and imports.

ALTER TABLE accounts ADD COLUMN account_number TEXT CHECK (account_number IS NULL OR (account_number <> '' AND account_number NOT GLOB '*[^A-Za-z0-9]*'));
ALTER TABLE accounts ADD COLUMN user_number TEXT CHECK (user_number IS NULL OR (user_number <> '' AND user_number NOT GLOB '*[^A-Za-z0-9]*'));
