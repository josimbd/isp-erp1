import {useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent} from "react";
import {createPortal} from "react-dom";
import {useLocation} from "react-router";
import {useUiLanguage} from "../lib/use-ui-language";
import {addCalendarDays, addCalendarMonths, calendarYearChoices, daysInCalendarMonth, formatCalendarDate, localClockTime, parseCalendarDate, todayCalendarDate, utcCalendarDate, withinCalendarBounds, type CalendarDate} from "../lib/calendar-picker";
import "../styles/date-picker.css";

function editableDateInput(target: EventTarget | null): HTMLInputElement | null {
  return target instanceof HTMLInputElement && (target.type === "date" || target.type === "datetime-local") &&
    target.isConnected && !target.matches(":disabled") && !target.readOnly &&
    target.getAttribute("aria-disabled") !== "true" && !target.closest("[inert]") && target.getClientRects().length > 0 ? target : null;
}
function validValue(input: HTMLInputElement, value: string): boolean {
  // Native HTML constraint logic: min, max, step and its defaultValue base.
  // Keep the actual field and its React value tracker untouched until commit.
  const probe = document.createElement("input");
  probe.type = input.type;
  for (const key of ["min", "max", "step", "value"]) {
    const attr = input.getAttribute(key);
    if (attr !== null) probe.setAttribute(key, attr);
  }
  probe.value = value;
  return probe.value !== "" && probe.validity.valid;
}
function setNativeValue(input: HTMLInputElement, value: string) {
  if (!editableDateInput(input) || input.value === value) return;
  // Bypass React's instance value tracker, not React's onChange handler.
  // Native input/change listeners and controlled or uncontrolled forms all receive the change.
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", {bubbles: true}));
  input.dispatchEvent(new Event("change", {bubbles: true}));
}

type OpenPicker = {input: HTMLInputElement; key: number};

export function GlobalDatePicker() {
  const location = useLocation();
  const [open, setOpen] = useState<OpenPicker | null>(null);
  const current = useRef<HTMLInputElement | null>(null);
  const sequence = useRef(0);
  const popup = useRef<HTMLDivElement | null>(null);
  const close = (restoreFocus = false) => {
    const input = current.current;
    current.current = null;
    setOpen(null);
    if (restoreFocus && input?.isConnected && !input.matches(":disabled")) input.focus({preventScroll: true});
  };
  useEffect(() => {
    const activate = (input: HTMLInputElement) => {
      if (current.current === input) return;
      current.current = input;
      setOpen({input, key: ++sequence.current});
    };
    const pointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || popup.current?.contains(event.target as Node)) return;
      const input = editableDateInput(event.target);
      if (input) {
        // Suppress the platform picker/focus gesture; click opens our popup.
        // Keyboard input remains native when the popup is closed.
        event.preventDefault();
        return;
      }
      if (current.current) close();
    };
    const click = (event: MouseEvent) => {
      const input = editableDateInput(event.target);
      if (!input) return;
      event.preventDefault();
      activate(input);
    };
    const keys = (event: KeyboardEvent) => {
      if (popup.current?.contains(event.target as Node)) return;
      const input = editableDateInput(event.target);
      if (input && (event.key === "Enter" || event.key === " " || (event.altKey && event.key === "ArrowDown"))) {
        event.preventDefault();
        activate(input);
      } else if (event.key === "Escape" && current.current) {
        event.preventDefault();
        close(true);
      }
    };
    const focusIn = (event: FocusEvent) => {
      if (current.current && event.target!==current.current && !popup.current?.contains(event.target as Node)) close();
    };
    const reset = (event: Event) => {if(current.current?.form===event.target)close();};
    document.addEventListener("focusin", focusIn, true);
    document.addEventListener("reset", reset, true);
    document.addEventListener("pointerdown", pointerDown, true);
    document.addEventListener("click", click, true);
    document.addEventListener("keydown", keys, true);
    return () => {
      document.removeEventListener("focusin", focusIn, true);
      document.removeEventListener("reset", reset, true);
      document.removeEventListener("pointerdown", pointerDown, true);
      document.removeEventListener("click", click, true);
      document.removeEventListener("keydown", keys, true);
    };
  }, []);
  useEffect(() => { close(); }, [location.pathname, location.search]);
  if (!open) return null;
  return <CalendarPopover key={open.key} input={open.input} popupRef={popup} close={close}/>;
}

function CalendarPopover({input, popupRef, close}: {
  input: HTMLInputElement; popupRef: React.RefObject<HTMLDivElement | null>; close: (restoreFocus?: boolean) => void;
}) {
  const {language, t} = useUiLanguage();
  const id = useId();
  const openedValue = useRef(input.value);
  const committing = useRef(false);
  const preferred = parseCalendarDate(input.value) ?? todayCalendarDate();
  const lower = parseCalendarDate(input.min), upper = parseCalendarDate(input.max);
  const firstDate = lower && formatCalendarDate(preferred) < formatCalendarDate(lower) ? lower :
    upper && formatCalendarDate(preferred) > formatCalendarDate(upper) ? upper : preferred;
  const [visible, setVisible] = useState(firstDate);
  const [chosen, setChosen] = useState<CalendarDate | null>(() => parseCalendarDate(input.value));
  const [time, setTime] = useState(() => input.value.split("T")[1] || localClockTime());
  const [today] = useState(todayCalendarDate);
  const [themeStyle, setThemeStyle] = useState<CSSProperties>({});
  const [dark, setDark] = useState(false);
  const [position, setPosition] = useState<CSSProperties>({visibility:"hidden"});
  const [, setRevision] = useState(0);
  const focusDay = useRef(false);
  const datetime = input.type === "datetime-local";
  const locale = language === "bn" ? "bn-BD" : "en";
  const monthName = new Intl.DateTimeFormat(locale, {month:"long", timeZone:"UTC"});
  const fullDate = new Intl.DateTimeFormat(locale, {dateStyle:"full", timeZone:"UTC"});
  const numbers = new Intl.NumberFormat(locale, {useGrouping:false});
  const todayText = formatCalendarDate(today);
  const selectedText = chosen ? formatCalendarDate(chosen) : "";
  const visibleText = formatCalendarDate(visible);
  const weekdayFmt = new Intl.DateTimeFormat(locale, {weekday:"short", timeZone:"UTC"});
  const startOfWeek = addCalendarDays(today, -utcCalendarDate(today).getUTCDay()) ?? today;
  const weekdays = Array.from({length:7}, (_, day) => weekdayFmt.format(utcCalendarDate(addCalendarDays(startOfWeek,day) ?? startOfWeek)));
  const canChoose = (date: CalendarDate) => withinCalendarBounds(date, input.min, input.max) &&
    (datetime || validValue(input, formatCalendarDate(date)));
  const commit = (value: string) => {
    if (!editableDateInput(input) || input.value!==openedValue.current) {close(); return;}
    if (value !== "" && !validValue(input, value)) return;
    committing.current = true;
    try {setNativeValue(input, value);} finally {committing.current=false;}
    close(true);
  };
  const selectDay = (date: CalendarDate) => {
    if (!canChoose(date)) return;
    if (!datetime) {commit(formatCalendarDate(date)); return;}
    setVisible(date);
    setChosen(date);
  };

  useLayoutEffect(() => {
    const popup = popupRef.current;
    if (!popup) return;
    const old = {hasPopup:input.getAttribute("aria-haspopup"), expanded:input.getAttribute("aria-expanded"), controls:input.getAttribute("aria-controls")};
    input.setAttribute("aria-haspopup","dialog");
    input.setAttribute("aria-expanded","true");
    input.setAttribute("aria-controls",id);
    // The browser top layer avoids clipping in drawers, fixed headers and native dialogs.
    // Older browsers still use the fixed body/dialog portal.
    if (typeof popup.showPopover === "function") {
      try {popup.showPopover();} catch {popup.removeAttribute("popover");}
    }
    const update = () => {
      if (!editableDateInput(input)) { close(); return; }
      const css = getComputedStyle(input);
      const token = (...names: string[]) => names.map(name=>css.getPropertyValue(name).trim()).find(Boolean);
      setThemeStyle({
        "--calendar-surface":token("--ws-card","--bg-surface","--surface"),
        "--calendar-ink":token("--ws-ink","--color-text-main"),
        "--calendar-muted":token("--ws-muted","--text-muted"),
        "--calendar-border":token("--ws-stroke","--border"),
        "--calendar-primary":token("--ws-sky","--color-primary","--erp-accent"),
        "--calendar-accent":token("--ws-violet","--color-accent"),
        fontFamily: css.fontFamily,
      } as CSSProperties);
      setDark(input.closest("[data-theme]")?.getAttribute("data-theme")==="dark" || css.colorScheme==="dark");
      const viewport = window.visualViewport;
      const width = viewport?.width ?? window.innerWidth;
      const height = viewport?.height ?? window.innerHeight;
      const leftEdge = viewport?.offsetLeft ?? 0, topEdge = viewport?.offsetTop ?? 0;
      const edge = 8;
      const rect = input.getBoundingClientRect();
      if (rect.bottom < topEdge || rect.top > topEdge + height) { close(); return; }
      const boxWidth = Math.min(330, Math.max(0, width - edge * 2));
      // Use the measured popup height (which may include a time control).
      const boxHeight = Math.min(popup.scrollHeight || 390, height - edge * 2);
      const below = topEdge + height - rect.bottom - edge;
      const above = rect.top - topEdge - edge;
      const desiredTop = below >= boxHeight || below >= above ? rect.bottom + 6 : rect.top - boxHeight - 6;
      setPosition({left:Math.max(leftEdge+edge, Math.min(rect.left, leftEdge+width-boxWidth-edge)),
        top:Math.max(topEdge+edge, Math.min(desiredTop,topEdge+height-boxHeight-edge)),
        width:boxWidth, maxHeight:Math.max(0,height-edge*2), visibility:"visible"});
    };
    update();
    const resize = new ResizeObserver(update);
    resize.observe(popup);
    resize.observe(input);
    window.addEventListener("resize",update);
    window.addEventListener("scroll",update,true);
    window.visualViewport?.addEventListener("resize",update);
    window.visualViewport?.addEventListener("scroll",update);
    // Observe only while open, and only the input/its ancestors for
    // attribute changes; live polling elsewhere need not relayout the picker.
    const observer = new MutationObserver(() => {
      if (!editableDateInput(input) || input.value!==openedValue.current) {close(); return;}
      setRevision(v=>v+1);
      update();
    });
    for(let element:Element|null=input;element;element=element.parentElement){
      observer.observe(element,{attributes:true,attributeFilter:["disabled","readonly","aria-disabled","min","max","step","type","class","style","data-theme","value","hidden","inert"]});
    }
    const removalObserver = new MutationObserver(() => {if (!input.isConnected || !editableDateInput(input)) close();});
    removalObserver.observe(document.body,{subtree:true,childList:true});
    const onNativeInput = () => {if(!committing.current&&input.value!==openedValue.current)close();};
    input.addEventListener("input",onNativeInput);
    return () => {
      input.removeEventListener("input",onNativeInput);
      resize.disconnect(); observer.disconnect(); removalObserver.disconnect();
      window.removeEventListener("resize",update); window.removeEventListener("scroll",update,true);
      window.visualViewport?.removeEventListener("resize",update); window.visualViewport?.removeEventListener("scroll",update);
      if (typeof popup.hidePopover==="function") {try {popup.hidePopover();} catch {}}
      for (const [name,value] of ([["aria-haspopup",old.hasPopup],["aria-expanded",old.expanded],["aria-controls",old.controls]] as const)) {
        if (value===null) input.removeAttribute(name); else input.setAttribute(name,value);
      }
    };
  }, [input,id]);
  useLayoutEffect(() => {
    const button = popupRef.current?.querySelector<HTMLButtonElement>(`button[data-day="${visibleText}"]:not(:disabled)`) ?? popupRef.current?.querySelector<HTMLButtonElement>('button[data-day][tabindex="0"]:not(:disabled)');
    if (focusDay.current) {focusDay.current=false; button?.focus({preventScroll:true});}
  }, [visibleText]);
  useEffect(() => {
    const popup = popupRef.current;
    const button = popup?.querySelector<HTMLButtonElement>(`button[data-day="${visibleText}"]:not(:disabled)`) ?? popup?.querySelector<HTMLButtonElement>('button[data-day][tabindex="0"]:not(:disabled)');
    (button ?? popup?.querySelector<HTMLButtonElement>("button:not(:disabled)"))?.focus({preventScroll:true});
  }, []);
  const navigate = (date: CalendarDate | null, focus = false) => {
    if (!date) return;
    focusDay.current = focus;
    setVisible(date);
  };
  const dayKey = (event: ReactKeyboardEvent<HTMLButtonElement>, date: CalendarDate) => {
    let next: CalendarDate | null = null;
    switch(event.key){
      case "ArrowLeft": next=addCalendarDays(date,-1);break;
      case "ArrowRight": next=addCalendarDays(date,1);break;
      case "ArrowUp": next=addCalendarDays(date,-7);break;
      case "ArrowDown": next=addCalendarDays(date,7);break;
      case "Home": next=addCalendarDays(date,-utcCalendarDate(date).getUTCDay());break;
      case "End": next=addCalendarDays(date,6-utcCalendarDate(date).getUTCDay());break;
      case "PageUp": next=addCalendarMonths(date,event.shiftKey?-12:-1);break;
      case "PageDown": next=addCalendarMonths(date,event.shiftKey?12:1);break;
      default: return;
    }
    event.preventDefault();
    // Skip blocked dates without putting keyboard focus on a disabled button.
    // Stop at bounds and avoid unbounded searches for unusual step values.
    const direction = next && formatCalendarDate(next) < formatCalendarDate(date) ? -1 : 1;
    for (let i=0;next && i<366;i++){
      if (canChoose(next)) {navigate(next,true);return;}
      next=addCalendarDays(next,direction);
    }
  };
  const firstWeekday = utcCalendarDate({...visible,day:1}).getUTCDay();
  const days = Array.from({length:daysInCalendarMonth(visible.year,visible.month)},(_,i)=>({...visible,day:i+1}));
  const calendarCells = Array.from({length:firstWeekday},()=>null as CalendarDate|null).concat(days);
  while(calendarCells.length%7) calendarCells.push(null);
  const focusable = canChoose(visible) ? visibleText : days.find(canChoose);
  const focusableText = typeof focusable==="string" ? focusable : focusable ? formatCalendarDate(focusable) : "";
  const years = calendarYearChoices(visible.year,input.min,input.max,today);
  const future = addCalendarDays(today,30);
  const dateTimeValue = chosen && time ? formatCalendarDate(chosen)+"T"+time : "";
  const dateTimeValid = datetime && !!dateTimeValue && validValue(input,dateTimeValue);
  // Keep the portal within an already open native dialog when needed, so
  // its modal focus containment remains intact. Popover still escapes clipping.
  const target = input.closest("dialog[open]") ?? document.body;
  return createPortal(<div id={id} ref={popupRef} role="dialog" aria-label={t("Calendar")} aria-modal="false" className="erp-calendar-picker" data-theme={dark?"dark":"light"}
    popover={typeof HTMLElement.prototype.showPopover === "function" ? "manual" : undefined} style={{...themeStyle,...position}}
    onKeyDown={event=>{if(event.key==="Escape"){event.preventDefault();event.stopPropagation();close(true);}
      else if(event.key==="Enter"&&event.target instanceof HTMLInputElement){event.preventDefault();if(dateTimeValid)commit(dateTimeValue);}}}>
    <div className="erp-calendar-title"><strong>{datetime?t("Date and time"):t("Select date")}</strong><button type="button" aria-label={t("Close")} onClick={()=>close(true)}>×</button></div>
    <div className="erp-calendar-toolbar">
      <button type="button" aria-label={t("Previous month")} disabled={!addCalendarMonths(visible,-1)} onClick={()=>navigate(addCalendarMonths(visible,-1))}>‹</button>
      <select aria-label={t("Month")} value={visible.month} onChange={event=>{const month=Number(event.target.value);navigate({...visible,month,day:Math.min(visible.day,daysInCalendarMonth(visible.year,month))});}}>
        {Array.from({length:12},(_,i)=>i+1).map(month=><option key={month} value={month}>{monthName.format(utcCalendarDate({year:visible.year,month,day:1}))}</option>)}
      </select>
      <select aria-label={t("Year")} value={visible.year} onChange={event=>{const year=Number(event.target.value);navigate({...visible,year,day:Math.min(visible.day,daysInCalendarMonth(year,visible.month))});}}>
        {years.map(year=><option key={year} value={year}>{numbers.format(year)}</option>)}
      </select>
      <button type="button" aria-label={t("Next month")} disabled={!addCalendarMonths(visible,1)} onClick={()=>navigate(addCalendarMonths(visible,1))}>›</button>
    </div>
    <div className="erp-calendar-grid" role="grid" aria-label={monthName.format(utcCalendarDate(visible))+" "+numbers.format(visible.year)}>
      <div role="row" className="erp-calendar-week">{weekdays.map((day,i)=><span key={i} role="columnheader">{day}</span>)}</div>
      {Array.from({length:calendarCells.length/7},(_,week)=><div role="row" key={week} className="erp-calendar-week">{calendarCells.slice(week*7,week*7+7).map((date,i)=>{
        if (!date) return <span key={i} role="gridcell" aria-hidden="true"/>;
        const value=formatCalendarDate(date), selected=value===selectedText, isToday=value===todayText;
        return <div role="gridcell" key={i} aria-selected={selected}><button type="button" data-day={value} aria-label={fullDate.format(utcCalendarDate(date))}
          aria-current={isToday?"date":undefined} tabIndex={value===focusableText?0:-1} disabled={!canChoose(date)}
          className={selected?"is-selected":isToday?"is-today":undefined} onClick={()=>selectDay(date)} onKeyDown={event=>dayKey(event,date)}>{numbers.format(date.day)}</button></div>;
      })}</div>)}
    </div>
    {datetime&&<label className="erp-calendar-time">{t("Time")}<input type="time" value={time} step={input.getAttribute("step")||"60"} onChange={event=>setTime(event.target.value)}/></label>}
    {datetime&&chosen&&!dateTimeValid&&<small role="status" className="erp-calendar-hint">{t("Date or time outside allowed range")}</small>}
    <div className="erp-calendar-footer">
      <button type="button" disabled={!canChoose(today)} onClick={()=>selectDay(today)}>{t("Today")}</button>
      <button type="button" disabled={!future||!canChoose(future)} onClick={()=>future&&selectDay(future)}>{t("+30 Days")}</button>
      <button type="button" onClick={()=>commit("")}>{t("Clear")}</button>
      {datetime&&<button type="button" className="erp-calendar-apply" disabled={!dateTimeValid} onClick={()=>commit(dateTimeValue)}>{t("Apply")}</button>}
    </div>
  </div>,target);
}
