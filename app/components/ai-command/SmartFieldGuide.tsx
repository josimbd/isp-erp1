import type {ReactNode} from 'react';
export function SmartFieldGuide({empty, bn,en, suggestions=[],onChoose,children}:{empty:boolean;bn:string;en:string;suggestions?:string[];onChoose?:(value:string)=>void;children?:ReactNode}){
 return <>{children}{empty&&<div className="ai-guide"><span lang="bn">এখানে কী দেবেন: {bn}</span><span lang="en">What to enter: {en}</span>{suggestions.length>0&&onChoose&&<div className="ai-guide-pills">{[...new Set(suggestions)].map(value=><button type="button" key={value} onClick={()=>onChoose(value)}>{value}</button>)}</div>}</div>}</>;
}
