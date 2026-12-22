import {readdirSync,readFileSync} from "node:fs"
import postcss from "postcss"
import assert from "node:assert/strict"

let count=0
for(const root of ["app","src"]){
  for(const relative of readdirSync(root,{recursive:true})){
    if(!/\.(css|tsx)$/.test(relative))continue
    const file=root+"/"+relative, text=readFileSync(file,"utf8")
    assert.ok(!/^(<<<<<<< |=======\s*$|>>>>>>> )/m.test(text),"Unresolved conflict in "+file)
    if(file.endsWith(".css")){
      const sheet=postcss.parse(text,{from:file})
      sheet.walkRules(rule=>assert.ok(rule.selector.trim(),"Empty selector in "+file))
    }
    count++
  }
}
console.log("PASS UI lint",count,"styles and components")
