-- Register existing actions only; never assign grants or enable cache.
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('cache.server.view','cache','view','View cache server'),
 ('cache.server.manage','cache','manage','Manage cache server'),
 ('cache.server.bypass','cache','bypass','Manage client cache bypass'),
 ('cache.server.license','platform','license','Platform owner cache license and enrollment');
