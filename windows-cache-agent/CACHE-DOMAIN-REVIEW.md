# Cache-domain catalogue proposal verifier (review-only)

Both packages expose the same optional data-only reviewer for the owner-approved
uklans/cache-domains source. No actual upstream source was fetched during these
fixtures. The helper doesn't execute repository code, install a cache engine,
change DNS/Nginx, edit an approved list, or start a schedule.

Configure the exact operator-approved HTTPS raw source origin, owner/repo,
full immutable Git commit SHA, SHA-256 of cache_domains.json and SHA-256 of every
named .txt file, and explicitly reviewed registrable service DNS roots.
Manifest schema: cache_domains array, each item contains domain_files filenames.
Other JSON fields are treated as inert data. The reader is bounded by file/body,
file count and domain count limits, denies traversal/embedded credentials,
redirects, unpinned revisions/digests and unknown DNS roots. Exact and wildcard
entries are separate: a wildcard covers subdomains, not the apex itself.
Common public suffixes and local/IP/URL patterns are denied. This is not a full
public suffix database; the owner must independently verify registrable roots.

weeklyCatalogueProposal is an opt-in weekly scheduling boundary, OFF by default.
It returns a candidate list, added/removed diff and canonical candidate SHA-256.
The caller can persist the returned reviewState in its existing private review
cache (last attempt, last successful proposal and error code). A failed review
leaves last success and approved input untouched. A new upstream revision/digest
must be independently acquired and approved as candidate metadata; the helper
does not silently trust a floating main/master branch or poll an unapproved
repository. No automatic apply or production cache reload exists.

Tests: node --test cache-domain-review.test.mjs (synthetic mock fetch only).
