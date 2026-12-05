// Геометрия: расстояния (плоская аппроксимация — точность достаточна в радиусе задач).

export function distNm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dlat = (lat2 - lat1) * 60;
  const dlon = (lon2 - lon1) * 60 * Math.cos(((lat1 + lat2) / 2) * (Math.PI / 180));
  return Math.hypot(dlat, dlon);
}

export function distM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  return distNm(lat1, lon1, lat2, lon2) * 1852;
}

// Радиусы захвата: гейт/гейт-субстоянка — плотнее, удалённая и стартовая — свободнее.
export const STAND_RADIUS_M: Record<string, number> = {
  gate: 30,
  remote: 70,
  cargo: 60,
};
export const DEFAULT_STAND_RADIUS_M = 50;
export const STARTUP_RADIUS_M = 80;

export function standRadiusM(kind?: string | null): number {
  return (kind && STAND_RADIUS_M[kind]) || DEFAULT_STAND_RADIUS_M;
}
