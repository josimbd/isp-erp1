# Owner-generated one-time enrollment — review scope

The helper accepts the authenticated owner-generated JSON download descriptor
(schema_version: 1, os: windows or ubuntu, erp_origin, enrollment_endpoint:
 /api/cache/enroll, enrollment_grant, intent_id, node_id, expires_at).
The grant is short-lived (maximum 15 minutes) and consumed once. It must be
delivered from the owner's authenticated ERP POST download, not a URL parameter,
public GET, chat message, or command-line argument.

The verified installer generator must embed the exact HTTPS ERP origin that
served the authenticated download as the trustedOrigin binding. The helper
rejects mismatching origins, arbitrary endpoints, OS mismatch, expired grants,
or descriptors with unexpected fields. It offers no executable CLI taking
arbitrary origin/secret values. Importing it is inert. An installer must first
create the restricted owner data directory (0700/0600 on Ubuntu or verified
restricted Windows ACL), then supply the descriptor privately in memory or
through loadPrivateGrantBundle from a protected file. Do not copy the source
descriptor into long-term agent configuration.

Example integration structure for the authenticated installer generator, not
a freestanding command:

    import {loadPrivateGrantBundle,enrollCacheNode} from './enroll.mjs';
    // trustedOrigin must be the verified origin embedded by the owner installer generator.
    const bundle = await loadPrivateGrantBundle(privateDescriptorPath, trustedOrigin);
    const receipt = await enrollCacheNode({trustedOrigin,bundle,dataDir:privateDataDirectory});

Do not log the descriptor or any credentials. The receipt contains only node
ID, license expiry and BYPASS status. The helper stages erp-token.secret and
a separately generated dashboard-password.secret with exclusive private
writes, plus safe enrollment-config.json metadata. It does not return or print
the stage key, dashboard password, grant, raw device identity, or tunnel key.
A local raw hardware hint, when supplied, is converted to a one-time-grant
scoped pseudonymous UUID before transmission. It is only an anti-abuse hint,
not an immutable identity, authentication credential or recovery mechanism.

A durable exclusive marker is created before sending the HTTPS POST. If the
response is lost, the grant might be spent: no automatic retry or key retrieval
is attempted, and prior files are not overwritten. Recovery belongs to the
authenticated owner, withdrawing/revoking the unreleased prior license before
issuing a fresh grant. A UUID alone can never recover a stage key. A consumed
or expired downloaded descriptor is not duplicated into the installed data;
the original file remains owner-managed.

This library does not install Node, cloudflared, systemd services, firewall,
public exposure, cache engine or privileged software. Runtime configuration
(including dedicated cache root/mount and local dashboard) and executable
installer packaging/OS acceptance remain review gates. The current separate
manual installer remains unchanged. Fixtures use only injected mock fetcher
and synthetic private files:

    node --test enroll.test.mjs

Windows ACL execution requires separate physical Windows verification.
