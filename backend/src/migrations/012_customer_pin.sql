-- 012_customer_pin: a customer can be pinned (تثبيت) so he is always on top of the customers screen.
-- pinned_at = when he was pinned (NULL = not pinned). The limit (3) is enforced by the service, not here, so it can change without a migration.

ALTER TABLE customers ADD COLUMN pinned_at TEXT;
CREATE INDEX ix_customers_pinned ON customers(pinned_at) WHERE deleted_at IS NULL AND pinned_at IS NOT NULL;
