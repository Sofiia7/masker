/**
 * Made-up sample documents. Every name, number and address here is fictional:
 * 4111 1111 1111 1111 is a public test card, 123-45-6789 was never issued as an SSN,
 * and 555-01xx phone numbers are reserved for fiction.
 */
export const DOCTOR_LETTER = `Lakeview Neurology Associates
220 Harbor View Drive, Suite 4B
Millbrook, OR 97000
Phone: (503) 555-0142

November 18, 2026

Dear Ms. Dana Whitfield,

Patient: Dana R. Whitfield
DOB: 03/12/1985
MRN: 00483921
Member ID: XJH-4471-02

Thank you for coming in on November 12. Your MRI of the brain shows two small white matter lesions (T2 hyperintensities) in the left frontal lobe. These findings are nonspecific. They can be seen with migraine, small vessel changes, or, less commonly, early demyelinating disease such as multiple sclerosis.

You mentioned that numbness in your right hand makes it hard to handle the birds in your work as the only licensed falconry instructor in Millbrook. I would like to repeat the MRI with contrast in 3 months, and to order a lumbar puncture if new symptoms appear before then.

Your copay of $40 was charged to the card on file, 4111 1111 1111 1111. Insurance on file: Cascade Health Plan, subscriber SSN 123-45-6789.

A copy of this letter was mailed to 1847 Alder Creek Rd, Millbrook, OR 97000 and sent to dana.whitfield@example.com. If your symptoms get worse, call us at (503) 555-0142 or your husband Tomas can reach me directly at +1 503 555 0199.

Sincerely,

Michael Osei, MD
Lakeview Neurology Associates`;

export const BANK_LETTER = `Northfield Community Bank
P.O. Box 4410, Springdale, AR 72700

October 30, 2026

Dear Mr. Raymond Castellano,

We were unable to process the automatic payment for loan number 88120-4471 on October 28, 2026 because of insufficient funds in checking account no. 5523019874 (routing number 082000549).

A returned payment fee of $35 has been added. To avoid further fees, please make a payment of $612.40 by November 15, 2026. You can pay online, by phone at 1-800-555-0110, or at any branch.

Account holder: Raymond J. Castellano
Mailing address: 77 Willow Bend Lane, Apt 3, Springdale, AR 72700
Email on file: r.castellano@example.org

Regards,

Priya Natarajan
Collections Department`;

export const SAMPLES = [
  { id: 'doctor', title: "Sample doctor's letter", text: DOCTOR_LETTER },
  { id: 'bank', title: 'Sample bank letter', text: BANK_LETTER },
];
