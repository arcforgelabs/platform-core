path "transit/encrypt/fixture-transit" {
  capabilities = ["update"]
}
path "transit/decrypt/fixture-transit" {
  capabilities = ["update"]
}
path "auth/token/renew-self" {
  capabilities = ["update"]
}
path "auth/token/lookup-self" {
  capabilities = ["read"]
}
