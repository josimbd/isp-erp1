import starterCatalog from '../packages/industry-presets/starter-catalog.json' with {type:'json'};
import {marketPresets} from '../packages/industry-presets/starter.mjs';

// Writes SQL to stdout only. No network, credentials, bindings or license mutations.
const literal=value=>`'${value.replaceAll("'","''")}'`;
for(const preset of marketPresets(starterCatalog)){
 const values=[preset.code,preset.title,preset.specification].map(literal).join(',');
 process.stdout.write(`INSERT OR IGNORE INTO inv_industry_presets(code,title,specification) VALUES(${values});\n`);
}