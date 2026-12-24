import { compute16 } from "./mod16"
export interface Metric17 {
  id: number
  label: string
  value: number
}

export function compute17(n: number): number {
  return compute16(n) + 17
}

export function createMetric17(seed: number): Metric17 {
  return {
    id: 17,
    label: "module-17",
    value: compute17(seed),
  }
}
