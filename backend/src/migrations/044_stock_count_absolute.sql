-- 044_stock_count_absolute: a count is an absolute quantity, and it only means anything against the book it was taken on.
-- His rule for stock: the parts physically sit in one place, and the device that applied the change first wins. A count is
-- not a movement: he counted what is in the drawer at that moment, so the row carries WHAT HE COUNTED and WHAT THE BOOK SAID
-- WHEN HE COUNTED IT. If the book on this device is still that number, the count applies; if movements have arrived since,
-- the count LOSES — it is reported with the numbers and the quantity is left alone. Otherwise a count taken on the phone
-- would silently overwrite purchases that arrived from the computer, and the other way round.
ALTER TABLE stock_movements ADD COLUMN counted_qty INTEGER;
ALTER TABLE stock_movements ADD COLUMN book_qty INTEGER;
