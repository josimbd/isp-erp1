// Run the same entrypoint in the checkout and in the isolated source archive.
// Resolve sibling imports relative to this module, never the invoking process.
import {imports,checkBoundaries} from "./module-boundaries.mjs"
import {checkOrphans} from "./dead-code.mjs"

const graph=imports()
checkBoundaries(graph)
checkOrphans(graph)
console.log("PASS import resolution and reviewed module boundaries",graph.links.size)
