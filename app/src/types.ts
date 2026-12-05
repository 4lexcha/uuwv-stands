// Типы данных stands-v2, VATSIM v3 и справочника типов.

export interface Variant {
  designator: string;
  lat?: number;
  lon?: number;
  types: string[];
  aip_verified: boolean;
  coords_inherited?: boolean;
  kind?: string;
  scope?: string;
  ops?: string;
  closed?: boolean;
  closed_source?: string;
  closed_notam?: boolean;
  seasonal?: string;
  temporary?: boolean;
  temporary_note?: string;
}

export interface Place {
  id: string;
  label: string;
  apron: string;
  apron_name: string;
  terminal?: string | null;
  apron_number?: string | null;
  access?: string | null;
  geometry_source: string;
  lat: number;
  lon: number;
  kind?: string | null;
  variants: Variant[];
  closed?: boolean;
  closed_source?: string;
  closed_notam?: boolean;
  closed_notam_source?: string;
  max_code?: string;
  classes?: string;
}

export interface Apron {
  id: string;
  name: string;
  terminals: string[];
  access?: string | null;
  v1_section?: string | null;
  note?: string;
}

export interface Startup {
  label: string;
  kind: string;
  lat: number;
  lon: number;
}

export interface AirportData {
  name: string;
  arp: [number, number] | null;
  arrival_radius_nm: number | null;
  aprons: Apron[];
  access_rules: Record<string, unknown>;
  ops_rules?: {
    gate_scope?: { dom_prefix?: string };
    operator_kind?: Record<string, string>;
    operator_apron?: Record<string, string>;
    charter?: { remarks_keywords?: string[]; operators?: string[] };
    cargo?: { operators?: string[] };
    regular_operators?: string[];
  };
  notam_cache?: {
    updated?: string;
    source?: string;
    checked?: string;
    closures?: string[];
  };
  places: Place[];
  startups: Startup[];
  aip_only_no_geometry: string[];
  unused_ese_geometry: unknown[];
}

export interface StandsData {
  meta: { version: string; generated: string; sources: Record<string, string> };
  airports: Record<string, AirportData>;
}

export interface TypeReference {
  aliases: Record<string, string>;
  wing_code: Record<string, string>;
  rotorcraft: string[];
  manual: string[];
}

export interface FlightPlan {
  aircraft?: string;
  aircraft_short?: string;
  departure?: string;
  arrival?: string;
  flight_rules?: string;
  remarks?: string;
}

export interface Pilot {
  callsign: string;
  name?: string;
  latitude: number;
  longitude: number;
  altitude: number;
  groundspeed: number;
  heading: number;
  flight_plan?: FlightPlan | null;
}

export interface VatsimData {
  pilots: Pilot[];
  general?: { update_timestamp?: string };
}
