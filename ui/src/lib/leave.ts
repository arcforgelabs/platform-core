// Leaving the console for another site (Stripe's checkout page). An object,
// so a test can watch the call.
export const leave = { to: (url: string) => window.location.assign(url) }
