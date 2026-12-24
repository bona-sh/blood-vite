import { compute13 } from "./mod13"
export interface Metric14 {
  id: number
  label: string
  value: number
}

export function compute14(n: number): number {
  return compute13(n) + 14
}

export function createMetric14(seed: number): Metric14 {
  return {
    id: 14,
    label: "module-14",
    value: compute14(seed),
  }
}
