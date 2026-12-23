// Everything HR must hold on a person before they can be given an operator login.
// The NIN is derived from the phone so that each test person has their own: the
// importer treats a shared NIN as the same human.
export function completePerson(phone) {
  const digits = String(phone).replace(/\D/g, "");
  return {
    legal_name: `Test Person ${digits.slice(-4)}`,
    nin: digits.slice(-10).padStart(11, "1"),
    residential_address: "1 Test Street, Lagos",
    drivers_licence_no: `LIC${digits.slice(-8)}`
  };
}
