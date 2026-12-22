import fs from "node:fs"
import path from "node:path"
import ts from "typescript"
import assert from "node:assert/strict"

const policies=[
  ["Auth", /^(?:auth|login|session|staff-auth|client-auth|webauthn|passkey)/],
  ["Client_POP", /^(?:client[_-]pop|pop|branch|reseller|customer|clients?)/],
  ["Billing", /^(?:billing|payments?|invoices?|ledger|monthly-billing|bkash|nagad|finance|paybill)/],
  ["MikroTik_API", /^(?:mikrotik|pppoe|routeros|router|simple-queue)/],
  ["OLT_SNMP", /^(?:(?:network[-.])?olt|onu|snmp)/],
  ["SMS_Gateway", /^(?:sms|whatsapp)/],
  ["Attendance", /^(?:hrm[-.])?(?:attendance|kiosk|staff-attendance)/],
]
export function domain(file) {
  const normalized=file.replaceAll("\\","/").toLowerCase()
  const explicit=normalized.match(/^(?:src|app)\/modules\/([^/]+)\//)?.[1]
  const name=explicit ?? path.basename(normalized).replace(/^(api\.|test-)/,"")
  return policies.find(([,rx])=>new RegExp(rx.source+"(?:[._-]|$)").test(name))?.[0] ?? null
}
export function projectFiles(){
  return ["app","workers","src"].flatMap(root=>fs.existsSync(root)?
    fs.readdirSync(root,{recursive:true}).filter(p=>/\.[cm]?[tj]sx?$/.test(p)&&!p.endsWith(".d.ts"))
      .map(p=>root+"/"+p):[]).sort()
}
export function imports(files=projectFiles()) {
  const options=ts.convertCompilerOptionsFromJson(ts.readConfigFile("tsconfig.json",ts.sys.readFile).config.compilerOptions,process.cwd()).options
  const cache=ts.createModuleResolutionCache(process.cwd(),x=>x,options)
  const links=new Map(), violations=new Set(), syntax=[]
  for(const file of files){
    const owner=domain(file)
    const source=ts.createSourceFile(file,fs.readFileSync(file,"utf8"),ts.ScriptTarget.Latest,true)
    // Bind each source in isolation as well as parsing it. Catch duplicate lexical
    // declarations before Vite, without constructing the full semantic program.
    ts.bindSourceFile(source,options)
    for(const d of [...source.parseDiagnostics,...source.bindDiagnostics]){
      const line=source.getLineAndCharacterOfPosition(d.start??0).line+1
      syntax.push(file+":"+line+" TS"+d.code)
    }
    const refs=new Set()
    links.set(file,refs)
    function walk(n) {
      let node
      if(ts.isImportDeclaration(n)||ts.isExportDeclaration(n)) node=n.moduleSpecifier
      if(ts.isImportEqualsDeclaration(n)&&ts.isExternalModuleReference(n.moduleReference))node=n.moduleReference.expression
      if(ts.isImportTypeNode(n)&&ts.isLiteralTypeNode(n.argument))node=n.argument.literal
      if(ts.isCallExpression(n)&&(n.expression.kind===ts.SyntaxKind.ImportKeyword||
        ts.isIdentifier(n.expression)&&n.expression.text==="require"))node=n.arguments[0]
      if(node){
        if(!ts.isStringLiteralLike(node)){
          if(owner)violations.add(file+" -> computed "+node.getText(source))
        }else{
          const id=node.text.split("?")[0]
          const hit=ts.resolveModuleName(id,path.resolve(file),options,ts.sys,cache).resolvedModule
          if(hit&&!hit.isExternalLibraryImport){
            const target=path.relative(process.cwd(),hit.resolvedFileName)
            refs.add(target)
            const other=domain(target)
            if(owner&&other&&owner!==other){
              const clause=ts.isImportDeclaration(n)?n.importClause:ts.isExportDeclaration(n)?n.exportClause:null
              violations.add(file+" -> "+target+" "+(clause?.getText(source).replace(/\s+/g,"")||n.getText(source).replace(/\s+/g,"")))
            }
          }else if(!hit&&id.startsWith(".")&&!fs.existsSync(path.resolve(path.dirname(file),id))&&!id.includes("/+types/")){
            syntax.push(file+" unresolved "+id)
          }
        }
      }
      ts.forEachChild(n,walk)
    }
    walk(source)
  }
  return {links,edges:[...violations].sort(),syntax}
}
export function checkBoundaries(graph,reviewed=JSON.parse(fs.readFileSync("scripts/reviewed-module-edges.json","utf8"))){
  assert.deepEqual(graph.syntax,[],"Unresolved imports or syntax errors: "+graph.syntax.slice(0,6).join(", "))
  const known=new Set(reviewed)
  const extra=graph.edges.filter(e=>!known.has(e))
  assert.deepEqual(extra,[],"Cross-module dependencies require src/core/eventBus: "+extra.slice(0,5).join(", "))
  assert.equal(reviewed.length,graph.edges.length,"Remove obsolete reviewed edges. Do not reuse an old exception.")
}
