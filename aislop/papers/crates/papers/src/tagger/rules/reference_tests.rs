use crate::{
    api::tests::page,
    tagger::answer,
    wire::{Field, ToTag},
};

const CASES: &[(&str, &str)] = &[
    (
        "Reference",
        "Birchbank Electric\nElectric Summary Sheet No. A-4\nResidential rate schedules\nRates effective January 15, 2027\nSchedule 42\nHow a residential customer bill is calculated\nEnergy $18.00\nMeter $2.00\nSubtotal $20.00\nTOTAL BILL $20.00\u{c}Schedule 55\nTOTAL BILL $29.00",
    ),
    (
        "Reference",
        "Lake Junction Water\nTariff No. 16\nSchedule 3: $4.50 per thousand gallons",
    ),
    ("Reference", "Seasonal rate sheet\nBasic service $7.50 per month"),
    (
        "Reference",
        "Orchard Bindery\nPrice list\nPaperback $4.00\nCloth $9.00\nHandwritten total $13.00",
    ),
    ("Reference", "Bridge design specifications\nLoad limits and materials"),
    ("Reference", "Accessibility standards\nSection 8: public paths"),
    (
        "Reference",
        "Orchard County\nVoters' pamphlet\nPropositions and candidate statements",
    ),
    (
        "Reference",
        "Guide to winter assistance\nHow to apply for a bill credit",
    ),
    (
        "Reference",
        "Registration form\nName: __________\nSignature: _______\nFee $7.50",
    ),
    (
        "Reference",
        "Sample invoice\nParts $15.00\nLabor $10.00\nAmount due $25.00\nDue date: 2026-10-11",
    ),
    (
        "Reference",
        "Schedule 11\nTotal bill $31.85\nSchedule 12\nTotal bill $29.50",
    ),
    (
        "Bill",
        "Birchbank Electric\nBill to: Ari Moss\nAccount number: 3377\nAmount due $68.00\nPay by 2026-12-16\u{c}Residential rate sheet\nRates effective October 1, 2026\nHow a customer bill is calculated\nTotal bill $33.00",
    ),
    (
        "Receipt",
        "Receipt\nInvoice #BR-37\nPrice list\nCloth $9.00\nPaid $9.00 by Visa",
    ),
    (
        "Statement",
        "Monthly statement\nAccount # 39-23\nOpening balance $81.00\nClosing balance $45.00\nSample invoice\nTotal $19.00",
    ),
    (
        "Statement",
        "Account statement\nAccount # 00331\nAri Moss\nOpening balance $82.00\nClosing balance $15.00\nExample: how a bill is calculated\nTotal bill $40.00",
    ),
    (
        "Certificate",
        "Registration form\nName: Ari Moss\nSignature: A. Moss\nFee $7.50",
    ),
    (
        "Letter",
        "Repair estimate\nDear Ari Moss,\nHere is our price list for your roof.\nRegards, Pine Repairs",
    ),
    (
        "Letter",
        "Quote for Ari Moss\nDear Ari,\nPrice list\nLabor $80.00\nSincerely, Pine Repairs",
    ),
    ("Manual", "Cedar Mixer\nUser guide\nModel: CM-18\nSafety instructions"),
    (
        "Datasheet",
        "CM-18 Datasheet\nElectrical characteristics\nAbsolute maximum ratings\nSpecifications",
    ),
];

#[test]
fn examples_are_not_personal_charges() {
    for &(kind, text) in CASES {
        let pages: Vec<_> = text
            .split('\u{c}')
            .enumerate()
            .map(|(i, t)| page(i as u32 + 1, t))
            .collect();
        let tagged = answer(&ToTag {
            known: vec![],
            total: pages.len() as u32,
            pages,
            arrived: "2026-12-29".parse().unwrap(),
            home_currency: "USD".into(),
            again: false,
            images: vec![],
        });
        let value = |field| {
            tagged
                .guesses
                .iter()
                .find(|g| g.field == field)
                .and_then(|g| g.value.as_deref())
        };
        assert_eq!(value(Field::Kind), Some(kind), "{text}");
        if kind == "Reference" {
            assert!(tagged.bill.is_none());
            assert!(
                !tagged
                    .guesses
                    .iter()
                    .any(|g| matches!(g.field, Field::Amount | Field::Due))
            );
            assert!(!value(Field::Summary).unwrap().contains('$'));
            if text.contains("Rates effective") {
                assert_eq!(value(Field::Date), Some("2027-01-15"));
            }
        }
        if kind == "Bill" {
            assert_eq!(value(Field::Amount), Some("USD68.00"));
            assert_eq!(value(Field::Due), Some("2026-12-16"));
        }
    }
}
