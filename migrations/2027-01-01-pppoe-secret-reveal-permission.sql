-- Additive only: a grant that lets a non-administrator role show a saved
-- PPPoE password inside its own branch/POP scope. No role receives it here;
-- the owner assigns it in Roles & Permissions.
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
('customers.pppoe_secret.reveal','customers','reveal_pppoe_secret','Show the saved PPPoE password of a customer in the staff member''s scope');
