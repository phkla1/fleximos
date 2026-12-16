import assert from "node:assert/strict";
import { test } from "node:test";
import {
  toPackageRow, toTransactionRow, toDriverRow, aggregateJumia,
  parseEventDate, parseAmount, phoneKey, normName, normType,
  jumiaConfigFromEnv, earningTypesFromEnv, type JumiaDay
} from "../../apps/ops-api/src/connectors/jumia.connector.js";

test("helpers: date, amount, phone, name, type parsing", () => {
  assert.equal(parseEventDate("10 Dec 2026"), "2026-12-10");
  assert.equal(parseEventDate("2026-12-10"), "2026-12-10");
  assert.equal(parseEventDate("2026-12-15T12:00:00"), "2026-12-15"); // live txn createdAt shape
  assert.equal(parseEventDate("2026-12-15 12:00:00"), "2026-12-15");
  assert.equal(parseEventDate("2026-12-155"), null);
  assert.equal(parseEventDate("garbage"), null);
  assert.equal(parseAmount("1,612.5"), 1612.5);
  assert.equal(parseAmount(""), null);
  // Jumia carries phones as "+234-0XXXXXXXXXX"; last-10 is the cross-platform key
  assert.equal(phoneKey("+234-09028392930"), "9028392930");
  assert.equal(phoneKey("0902"), null);
  // names come in a different order/spelling from ours — order-insensitive key
  assert.equal(normName("Steven Michael Emeje"), normName("Emeje Steven Michael"));
  assert.equal(normType("  Delivery Agent -  FWD "), "delivery agent - fwd");
});

test("config is env-gated (fixture or session), else null", () => {
  assert.equal(jumiaConfigFromEnv({} as any), null);
  const cfg = jumiaConfigFromEnv({ JUMIA_SESSION_FILE: "/box/session.json" } as any);
  assert.ok(cfg && cfg.baseUrl === "https://partners.jumia.com");
  const fx = jumiaConfigFromEnv({ JUMIA_FIXTURE_FILE: "/f.json" } as any);
  assert.ok(fx && fx.fixtureFile === "/f.json");
});

// A day's worth of rows: real verified entity 85812653 + synthetic edge cases.
function sampleDay(): JumiaDay {
  const packages = [
    // VERIFIED on portal 11 Dec: entity 85812653 -> Erinfolamin Saheed (1 parcel)
    { tracking_number: "JG-BAO-1148949326-9332", related_entity: "85812653", payment_method: "CashOnDelivery", event_date: "10 Dec 2026", rider_name: "Erinfolamin Saheed" },
    // multi-PARCEL single rider: 85834170 -> Steven (3 parcels) — fees counted ONCE
    { tracking_number: "A", related_entity: "85834170", event_date: "10 Dec 2026", rider_name: "Steven Michael Emeje" },
    { tracking_number: "B", related_entity: "85834170", event_date: "10 Dec 2026", rider_name: "Steven Michael Emeje" },
    { tracking_number: "C", related_entity: "85834170", event_date: "10 Dec 2026", rider_name: "Steven Michael Emeje" },
    { tracking_number: "D", related_entity: "85798409", event_date: "10 Dec 2026", rider_name: "Erinfolamin Saheed" },
    // GUARD: one entity, TWO distinct riders
    { tracking_number: "E", related_entity: "99999999", event_date: "10 Dec 2026", rider_name: "Steven Michael Emeje" },
    { tracking_number: "F", related_entity: "99999999", event_date: "10 Dec 2026", rider_name: "Erinfolamin Saheed" },
  ];
  const transactions = [
    // 85812653: delivery 1075 + surcharge 107.5 = 1182.5 (VERIFIED)
    { transaction_number: "T1", related_entity: "85812653", transaction_type: "Last Mile - Exceptional Surcharge Fee", transaction_date: "10 Dec 2026", total_amount: "107.5" },
    { transaction_number: "T2", related_entity: "85812653", transaction_type: "Delivery Agent - FWD - Customer Door Delivery Fee", transaction_date: "10 Dec 2026", total_amount: "1,075" },
    // 85834170 (VERIFIED on portal 11 Dec): a 3-PARCEL stop with just ONE delivery
    // fee + one surcharge = 1612.5 + 161.25 = 1773.75 (not 3x the delivery fee)
    { transaction_number: "T3", related_entity: "85834170", transaction_type: "Delivery Agent - FWD - Customer Door Delivery Fee", transaction_date: "10 Dec 2026", total_amount: "1,612.5" },
    { transaction_number: "T4", related_entity: "85834170", transaction_type: "Last Mile - Exceptional Surcharge Fee", transaction_date: "10 Dec 2026", total_amount: "161.25" },
    // duplicate transaction_number — must NOT double-count
    { transaction_number: "T3", related_entity: "85834170", transaction_type: "Delivery Agent - FWD - Customer Door Delivery Fee", transaction_date: "10 Dec 2026", total_amount: "1,612.5" },
    // 85798409: 1021.25 + 102.12 = 1123.37
    { transaction_number: "T5", related_entity: "85798409", transaction_type: "Delivery Agent - FWD - Customer Door Delivery Fee", transaction_date: "10 Dec 2026", total_amount: "1,021.25" },
    { transaction_number: "T6", related_entity: "85798409", transaction_type: "Last Mile - Exceptional Surcharge Fee", transaction_date: "10 Dec 2026", total_amount: "102.12" },
    // UNKNOWN type — surfaced, not counted
    { transaction_number: "T7", related_entity: "85812653", transaction_type: "Pickup Handling Fee", transaction_date: "10 Dec 2026", total_amount: "500" },
    // ORPHAN — fee entity with no package
    { transaction_number: "T8", related_entity: "70000000", transaction_type: "Delivery Agent - FWD - Customer Door Delivery Fee", transaction_date: "10 Dec 2026", total_amount: "900" },
    // multi-rider entity fee (held out by guard)
    { transaction_number: "T9", related_entity: "99999999", transaction_type: "Delivery Agent - FWD - Customer Door Delivery Fee", transaction_date: "10 Dec 2026", total_amount: "1,000" },
  ];
  return { event_date: "2026-12-10", packages: packages.map(toPackageRow), transactions: transactions.map(toTransactionRow), drivers: [] };
}

test("aggregate: per-entity fees, one rider, earning-type filter", () => {
  const agg = aggregateJumia(sampleDay(), earningTypesFromEnv({} as any));
  const erin = agg.perRiderDay.find((r) => r.rider_name_norm === normName("Erinfolamin Saheed"))!;
  const steven = agg.perRiderDay.find((r) => r.rider_name_norm === normName("Steven Michael Emeje"))!;
  // 85812653 (1182.5) + 85798409 (1123.37); the 500 "Pickup" fee is NOT counted
  assert.ok(Math.abs(erin.gross_ngn - (1182.5 + 1123.37)) < 0.001, `erin gross ${erin.gross_ngn}`);
  assert.equal(erin.entity_count, 2);
  // 3 parcels but ONE delivery fee + surcharge (1612.5+161.25); duplicate txn T3 ignored
  assert.ok(Math.abs(steven.gross_ngn - 1773.75) < 0.001, `steven gross ${steven.gross_ngn}`);
  assert.equal(steven.entity_count, 1);
});

test("aggregate: multi-rider entity is held out and flagged (owner guard)", () => {
  const agg = aggregateJumia(sampleDay());
  assert.equal(agg.multiRiderEntities.length, 1);
  assert.equal(agg.multiRiderEntities[0].stop_id, "99999999");
  assert.equal(agg.multiRiderEntities[0].riders.length, 2);
  // never attributed to anyone
  assert.ok(!agg.perRiderDay.some((r) => r.stop_ids.includes("99999999")));
});

test("aggregate: unknown fee types and orphan entities are surfaced, not silently dropped", () => {
  const agg = aggregateJumia(sampleDay());
  assert.deepEqual(agg.unknownTxnTypes, [{ type: "Pickup Handling Fee", count: 1, amount_ngn: 500 }]);
  assert.deepEqual(agg.orphanEntities, ["70000000"]);
});

test("toDriverRow derives full name, phone key, active flag", () => {
  const d = toDriverRow({ first_name: "Erinfolamin", last_name: "Saheed", phone: "+234-09028392930", document_id: "FFF19646AB95", status: "Active", active: true });
  assert.equal(d.full_name, "Erinfolamin Saheed");
  assert.equal(d.phone_key, "9028392930");
  assert.equal(d.document_id, "FFF19646AB95");
  assert.equal(d.active, true);
});

test("toDriverRow reads the LIVE portal roster shape (camelCase, portal id, idNumber)", () => {
  // The real /drivers payload (confirmed 16 Dec 2026): camelCase, a stable `id`,
  // phoneNumber, and idNumber (NIN or other gov ID). The connector must key on `id`.
  const d = toDriverRow({
    id: "a1b2c3d4", firstName: "JAMIU", lastName: "ADISA",
    email: "JAMIU@EXAMPLE.COM", phoneNumber: "+234-7057992868",
    idNumber: "86224958559", isAllocated: true, status: "ACTIVE"
  });
  assert.equal(d.jumia_driver_id, "a1b2c3d4");   // the portal id, not the ID number
  assert.equal(d.full_name, "JAMIU ADISA");
  assert.equal(d.phone, "+234-7057992868");
  assert.equal(d.phone_key, "7057992868");
  assert.equal(d.document_id, "86224958559");     // idNumber -> NIN candidate
  assert.equal(d.email, "jamiu@example.com");
  assert.equal(d.active, true);
});
