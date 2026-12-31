import type {CollectorTelemetryEnv,readDeviceSnapshots} from "./collector-telemetry.server";
import type {readHardwareHealth,readWeakOptics,OpticalReading} from "./olt-network-health.server";
import type {UnifiedSearchBar} from "../components/UnifiedSearchBar";
import type {UiText} from "../components/UiText";
import type {useStaffListRefresh} from "../components/use-staff-list-refresh";
import type {liveState} from "../../src/core/eventBus";
import type {ECOM_OLT_POLICY} from "./ecom-olt-policy";
export type Olt = { optical_alerts:number; rx_threshold:number|null; id: number; name: string; vendor: string | null; model: string | null; branch_name: string | null; pop_name: string | null; last_success_at: string | null };
export type Sample = {
  device_id: number; sample_type: "onu" | "pon"; item_key: string; status: string | null;
  rx_power_dbm: number | null; tx_power_dbm: number | null; source_timestamp: string; received_at: string;
  pon_key: string | null; distance_m:number|null; fresh: boolean;
};
export type Relation = { device_id: number; router_id: number | null; router_name: string; origin: "observed" | "assigned" };

export type OpticalMonitorData={viewer:number;olts:Olt[];samples:Sample[];relations:Relation[];q:string;weakReport:{count:number|null;configured:boolean|null;rows:(OpticalReading&{olt:string})[];page:number;hasMore:boolean}|null};
export type OpticalMonitorDependencies={allow:(permission:string)=>boolean;readHardwareHealth:typeof readHardwareHealth;readWeakOptics:typeof readWeakOptics;readDeviceSnapshots:typeof readDeviceSnapshots};
export type OpticalMonitorReader=(env:CollectorTelemetryEnv,session:Parameters<typeof readHardwareHealth>[1],request:Request)=>Promise<OpticalMonitorData>;
export type OpticalMonitorProps={data:OpticalMonitorData;t:(text:string)=>string;Search:typeof UnifiedSearchBar;Text:typeof UiText;useRefresh:typeof useStaffListRefresh;createStream:typeof liveState;policy:typeof ECOM_OLT_POLICY};
