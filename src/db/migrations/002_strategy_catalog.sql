-- Built-in catalogue of option strategies (owner request, 2026-12-05).
-- catalog_key links a row to an entry of src/domain/strategyCatalog.ts (null = the owner's own
-- strategy); visible decides whether the strategy is shown in the Strategies list and the option
-- form. Catalogue rows are created by the app at start (syncStrategyCatalog), not here, so the
-- catalogue can grow without a migration.

ALTER TABLE option_strategies ADD COLUMN catalog_key TEXT;
ALTER TABLE option_strategies ADD COLUMN visible INTEGER NOT NULL DEFAULT 1 CHECK (visible IN (0, 1));
CREATE UNIQUE INDEX ux_option_strategies_catalog_key ON option_strategies(catalog_key) WHERE catalog_key IS NOT NULL;
