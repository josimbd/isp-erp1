// Keys are the stable card names, independent of translation, order and Studio titles.
const person = "M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM2 21v-2a6 6 0 0 1 6-6h2a6 6 0 0 1 4 1.5";
const bill = "M14 21H4V3h11l4 4v4M14 3v5h5M8 11h5M8 15h3";
const hub = "M12 8v4M5 16v-4h14v4M9 2h6v6H9ZM2 16h6v6H2Z";
const calendar = "M20 10V5H3v16h9M7 3v4m9-4v4M3 10h17";
const clock = "M22 17a5 5 0 1 1-10 0 5 5 0 0 1 10 0Zm-5-3v3l2 1";
const coin = "M21 16a5 5 0 1 1-10 0 5 5 0 0 1 10 0Z";
const cart = "M2 3h3l3 12h4M6 6h16l-1 4M10 20a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z";
const symbols:Record<string,string> = {
  "Total Client":person+"M16 4a4 4 0 0 1 0 7m2 3q4 1 4 7M14 16q2 2 2 5",
  "Running Clients":person+"M15 19l2 2 5-6",
  "Inactive Clients":person+"M17 16v6m4-6v6",
  "Waiver Clients":"M3 3h9l10 10-9 9L3 12ZM7 7h.1M10 15l5-5m-5 1h.1m4.9 3h.1",
  "New Client":person+"M15 18h8m-4-4v8",
  "Renewed Clients":"M21 9a9 9 0 0 0-16-3L3 9m0-6v6h6M3 15a9 9 0 0 0 16 3l2-3m0 6v-6h-6M9 12l2 2 4-4",
  "Deactivated Clients":"M12 2v10M6 5a9 9 0 1 0 12 0",
  "Left Clients":"M10 3H4v18h6m-1-9h13m-5-5 5 5-5 5",
  "Billing Clients":bill+"M20 14a2 2 0 1 1-4 0 2 2 0 1 1 4 0Zm-6 8a4 4 0 0 1 8 0",
  "Paid Clients":bill+"M14 17l3 3 5-6",
  "Partially Paid":"M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM12 2v20m0-16 4 4m-4 1 6 6m-6-1 3 3",
  "Unpaid Clients":bill+"M19 14v4m0 3h.01",
  "Online Clients":"M2 8q10-9 20 0M5 12q7-6 14 0M8 16q4-4 8 0M13 20a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z",
  "Offline Clients":"M3 3l18 18M2 8q6-5 11-3M17 5l5 3M5 12l3-2M14 14l5-2M10 20h.1",
  "Unknown / Stale Clients":person+clock,
  "Online Devices":hub+"M15 18l2 2 5-6",
  "Overdue Clients":bill+clock,
  "Expiring Clients":calendar+clock,
  "Secret Disabled":"M3 3l18 18M7 7V5a5 5 0 0 1 10 0v4m0 1h3v11H4V10h3m5 5v3",
  "Secret Missing":"M12 3a8 8 0 1 0 8 8m-5-5a3 3 0 0 1 6 0c0 2-3 2-3 4m0 3h.01",
  "Blocked Clients":"M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM5 5l14 14",
  "Bill Date Expire":calendar+"M14 14l7 7m0-7-7 7",
  "Unpaid Extension":bill+clock,
  "Total POP":"M12 3a3 3 0 1 0 .01 0M12 9 6 22m6-13 6 13M8 18h8M5 2q-4 4 0 9M19 2q4 4 0 9",
  "Total POP Clients":hub+"M21 16a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm-6 6a4 4 0 0 1 8 0",
  "Enabled POP Clients":hub+"M14 19l3 3 5-6",
  "Disabled POP Clients":hub+"M15 16l6 6m0-6-6 6",
  "Monthly Bill":calendar+"M7 14h2m-2 3h2m5-3h7l-4 7m-3-4h7",
  "Collected Bill":"M2 14h4v7H2Zm4 1 5-2 5 1v3h-5m5 0 5-2 1 2-9 5-7-2M16 6a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z",
  "Discount":"M5 19 19 5M9 7a3 3 0 1 1-6 0 3 3 0 0 1 6 0Zm12 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
  "Total Due":"M5 2h14M5 22h14M7 2v5l10 10v5M17 2v5L7 17v5m0-16h10M8 19h8",
  "Service Sales Invoice":bill+"M15 13a4 4 0 0 0 5 5l-5 5m7-9-3 2-2-2 2-2",
  "Product Sales Invoice":"M12 2 2 7v10l10 5 10-5V7ZM2 7l10 5 10-5M12 12v10M7 5l10 5v4",
  "Income":"M3 5v15h18M6 15l5-5 3 3 7-9m-6 0h6v6",
  "Expense":"M3 5v15h18M6 6l5 5 3-3 7 8m-6 0h6v-6",
  "Credited Amount":"M10 19H3V5h18v5M3 9h18"+coin+"M13 16h6m-3-3v6",
  "POP Fund":"M3 7 17 3v4M3 7h18v14H3Zm18 5h-7v5h7m-4-2.5h.1",
  "POP Bill":bill+"M17 12v4m-4 4v-4h8v4m-8 1h.1m8 0h.1",
  "Receivable Amount":"M3 12v9h18v-9M12 2v13m-5-5 5 5 5-5M3 16h4l2 2h6l2-2h4",
  "Bandwidth Provider Bill":bill+"M14 16q4-4 8 0m-6 2q2-2 4 0m-2 3h.1",
  "Bandwidth Provider Due":"M2 7q10-9 20 0M5 11q4-4 9-3M8 15l2-1"+clock,
  "Bandwidth POP Bill":hub+"M15 16h7v6h-7Zm3-8 3-3-3-3",
  "Paid Salary":"M3 8h18v12H3ZM8 8V4h8v4M3 13h6m6 0h6m-12 2 2 2 4-5",
  "SMS Balance":"M10 17H8l-5 4V4h18v6M7 9h7"+coin+"M14 15h4m-4 2h3",
  "Purchase Payable Due":cart+clock,
  "Purchase Paid Amount":cart+"M14 17l3 3 5-7",
  "Cash On Hand":"M2 6h20v12H2ZM5 3h14M5 21h14M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM6 12h.1M18 12h.1",
  "Pending Tickets":"M10 19H2v-4a3 3 0 0 0 0-6V5h20v4l-2 1M8 8v2m0 3v2"+clock,
  "Processing Tickets":"M10 19H2v-4a3 3 0 0 0 0-6V5h20v4l-2 1M8 8v2m0 3v2M21 16a4 4 0 1 0-1 5m-3-5h4v-4",
  "Pending Task":"M10 21H4V5h5m6 0h5v5M9 3h6v4H9ZM8 11h3m-3 4h1"+clock,
  "Processing Task":"M10 21H4V5h5m6 0h5v5M9 3h6v4H9ZM8 11h3m-3 4h1M15 12v10l7-5Z",
  "Expiring in 3 Days":calendar+clock,
  "Open Tickets":"M2 5h20v4a3 3 0 0 0 0 6v4H2v-4a3 3 0 0 0 0-6ZM9 8v2m0 4v2m4-4h5",
  "Monthly POP expenses":calendar+"M14 14l7 7m0-5v5h-5",
};

export function DashboardMetricIcon({label}:{label:string}) {
  return <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={symbols[label] ?? bill}/>
  </svg>;
}
