import starterCatalog from '../packages/industry-presets/starter-catalog.json' with {type:'json'};
import {marketPresets} from '../packages/industry-presets/starter.mjs';

// Writes SQL to stdout only. No network, credentials, bindings or license mutations.
const literal=value=>`'${value.replaceAll("'","''")}'`;
const args=process.argv.slice(2);
if(args.length>1||args.length===1&&args[0]!=='--standalone')throw Error('Use --standalone for the ERP database; no arguments for the isolated registry');
const table=args.length?'inv_standalone_industry_presets':'inv_industry_presets';
for(const preset of marketPresets(starterCatalog)){
 const values=[preset.code,preset.title,preset.specification].map(literal).join(',');
 process.stdout.write(`INSERT OR IGNORE INTO ${table}(code,title,specification) VALUES(${values});\n`);
}