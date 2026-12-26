-- Finds all stores that sell a product. The primary key starts with store_id, so it cannot.
-- "available" is left out on purpose: it changes with every reserve, and keeping it in an index
-- would make each reserve slower.
CREATE INDEX stock_by_product ON inventory.stock (product_id);
