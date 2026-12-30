import { cloneElement, Children, Fragment, isValidElement, type ReactElement, type ReactNode } from "react";
import {useRouteLoaderData} from "react-router";
import type {Item} from "../services/zeroCodeEngine.server";
import type {StaffUi} from "../lib/ui-catalog";
import { byDashboardOrder } from "../lib/dashboard-layout";

type RowProps = {className:string; label?:string; heading?:ReactNode; children:ReactNode};
type CardProps = {"data-dash-card":string; hidden?:boolean; style?:React.CSSProperties; "data-studio-width"?:string};

export function CardRow({className,label,children,heading}:RowProps) {
  const grid=<div className={className} aria-label={label}>{children}</div>;
  return heading ? <section className="jbd-panel jbd-ops-row"><div className="jbd-panel-head">{heading}</div>{grid}</section> : grid;
}

// Keep matching neighbours in the same responsive grid, including after a move between sections.
type RowSplit = {at:number;firstClass:string;restClass:string;restLabel:string};
export function DashboardCardRows({children,order,split}:{children:ReactNode;order:string[];split?:RowSplit}) {
  const shell=useRouteLoaderData("root") as {hiddenWidgets?:string[];ui?:StaffUi|null;studioCards?:Item[]}|undefined;
  const widgets=shell?.ui?.widgets.filter(w=>w.page==="dashboard"&&w.renderer!=="shortcut")||[];
  const hidden=new Set(widgets.filter(w=>!w.visible).map(w=>w.key));
  for(const id of shell?.hiddenWidgets??[])hidden.add(id);
  const configured=new Map((shell?.studioCards??[]).map(card=>[card.id,card]));
  for(const card of configured.values())if(!card.enabled||card.archived)hidden.add(card.id);
  const studioOrder=Array.from(configured.values()).some(c=>c.revision)?Array.from(configured.keys()):[];
  const effectiveOrder=[...new Set([...studioOrder,...widgets.map(w=>w.key),...order])];
  const entries=Children.toArray(children).flatMap(row=>{
    if(!isValidElement<RowProps>(row)) return [];
    return Children.toArray(row.props.children).flatMap(card=>
      isValidElement<CardProps>(card) && !card.props.hidden && !hidden.has(card.props["data-dash-card"]) ? [{row:row.props,card}] : []);
  });
  const runs:{row:RowProps;cards:ReactElement<CardProps>[]}[]=[];
  for(const entry of effectiveOrder.length?byDashboardOrder(entries,effectiveOrder,entry=>entry.card.props["data-dash-card"]):entries) {
    const last=runs[runs.length-1];
    if(last?.row===entry.row) last.cards.push(entry.card);
    else runs.push({row:entry.row,cards:[entry.card]});
  }
  // Split only after the same RBAC/visibility and published ordering checks.
  // Existing Studio wide/full cards retain their published geometry instead
  // of being forced into the compact dashboard composition.
  const displayRuns=split?runs.flatMap(run=>{
    const hasWideCard=run.cards.some(card=>{
      const width=configured.get(card.props["data-dash-card"])?.spec.width;
      return width==="two"||width==="full";
    });
    if(hasWideCard)return [run];
    const first={row:{...run.row,className:run.row.className+" "+split.firstClass},cards:run.cards.slice(0,split.at)};
    const rest={row:{...run.row,className:run.row.className+" "+split.restClass,label:split.restLabel,heading:undefined},cards:run.cards.slice(split.at)};
    return rest.cards.length?[first,rest]:[first];
  }):runs;
  const headings=new Set<string>();
  return <>{displayRuns.map(({row,cards})=>{
    const heading=headings.has(row.className)?undefined:row.heading;
    headings.add(row.className);
    return <CardRow key={cards[0].props["data-dash-card"]} {...row} heading={heading}>
      {cards.map(card=><Fragment key={card.props["data-dash-card"]}>{configured.has(card.props["data-dash-card"])?cloneElement(card,{"data-studio-width":configured.get(card.props["data-dash-card"])?.spec.width}):card}</Fragment>)}
    </CardRow>;
  })}</>;
}
