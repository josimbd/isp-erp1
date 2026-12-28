import type {StoragePreset} from "../lib/storage-provider-catalog";

/** Local, safe SVG initials; never fetch arbitrary profile/logo URLs. */
export default function StorageProviderLogo({preset}:{preset:StoragePreset}){
 return <svg aria-hidden="true" className="storage-provider-logo" viewBox="0 0 40 40" width="32" height="32" focusable="false">
   <rect width="40" height="40" rx="9" fill={preset.color}/>
   <text x="20" y="21" dominantBaseline="middle" textAnchor="middle" fill="white" fontSize={preset.initials.length>2?10:13} fontWeight="700" fontFamily="system-ui,sans-serif">{preset.initials}</text>
 </svg>;
}
