import {useCallback, useEffect, useRef, type ComponentPropsWithoutRef, type FormEvent} from "react";
import {useUiLanguage} from "../lib/use-ui-language";

type Props = ComponentPropsWithoutRef<"button"> & {pending: boolean; pendingLabel?: string};
/** Preserve the original submitter name/value, styles, disabled guard and handler. */
export function LoadingSubmitButton({pending, pendingLabel, disabled, children, ...props}: Props) {
  const {t} = useUiLanguage();
  return <button {...props} disabled={!!disabled || pending} aria-busy={pending || props["aria-busy"]}>
    {pending ? <><span className="erp-loading-spinner" aria-hidden="true"/> {pendingLabel ?? t("Processing…")}</> : children}
  </button>;
}

/** Close the same-event double click gap before React Router publishes its
 * submitting state. No serialization or disabled attributes change before the
 * original Form handler captures the submitter. A canceled/invalid form cannot
 * leave a permanent lock. Independent forms have independent latches. */
export function useSubmissionGuard() {
  const latches = useRef(new Map<HTMLFormElement, ReturnType<typeof setTimeout>>());
  useEffect(() => () => {
    for (const timer of latches.current.values()) clearTimeout(timer);
    latches.current.clear();
  }, []);
  return useCallback((event: FormEvent<HTMLFormElement>, pending: boolean) => {
    const form = event.currentTarget;
    if (event.defaultPrevented || pending || latches.current.has(form)) {
      event.preventDefault();
      return;
    }
    const timer = setTimeout(() => latches.current.delete(form), 200);
    latches.current.set(form, timer);
  }, []);
}
