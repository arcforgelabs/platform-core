// Daily provider quantities with allocated AUD minor amounts. Omit for
// legacy charges without a measured breakdown. Storage is the daily
// contribution to GB-months, not the peak GB stored.
export type UsageMeter = {
  meter:
    'vultr_hour' | 'r2_gb_month' | 'r2_class_a' | 'r2_class_b' | 'access_seat'
  quantity: number
  cost: number
}
