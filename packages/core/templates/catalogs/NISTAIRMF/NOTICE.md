# NIST AI Risk Management Framework (AI RMF 1.0) – source and licence

- Publication: Artificial Intelligence Risk Management Framework (AI RMF 1.0), NIST AI 100-1,
  January 2023, <https://doi.org/10.6028/NIST.AI.100-1>, with the NIST AI RMF Playbook
  (<https://airc.nist.gov/airmf-resources/playbook/>); CPRT dataset version 1.1.0.
- Source: the NIST Cybersecurity and Privacy Reference Tool (CPRT) JSON export, retrieved
  2026-12-15 from
  <https://csrc.nist.gov/extensions/nudp/services/json/nudp/framework/version/AI_100_1_0_0/export/json?element=all>, 1,401,322 bytes, SHA-256
  `add55ca2e010629982d9c071868e541e5479ef8dfdc74be1a2960c552ff227ab`
- Build: `python3 -I scripts/build-nist-cprt-templates.py --only NISTAIRMF` (deterministic;
  downloads the export, or reads `DIR/AI_100_1_0_0.json` with `--src DIR`). Functions
  (`GOVERN`, in the order Govern, Map, Measure, Manage of AI 100-1) and categories
  (`GOVERN-1`) are groups, the 72 subcategories are controls (`GOVERN-1.1`, label
  `GOVERN 1.1`) with the subcategory as statement and the Playbook text (about, suggested
  actions, transparency and documentation questions) as guidance. The Playbook's
  literature references and resources are left out.
  The wording is unchanged.
- The Generative AI Profile (NIST AI 600-1) is not part of CPRT and is published as PDF
  only; it is not included.
- Licence: work of the U.S. Government, not subject to copyright protection in the United
  States (17 U.S.C. § 105); NIST content may be reused with attribution
  (<https://www.nist.gov/oism/copyrights>).
- Attribution: NIST AI Risk Management Framework (AI RMF 1.0), National Institute of Standards and Technology, U.S. Department of
  Commerce; data from the NIST Cybersecurity and Privacy Reference Tool (CPRT).
