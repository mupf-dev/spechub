# NIST Cybersecurity Framework (CSF) 2.0 – source and licence

- Publication: The NIST Cybersecurity Framework (CSF) 2.0, NIST CSWP 29, 26 February 2024,
  <https://doi.org/10.6028/NIST.CSWP.29>.
- Source: the NIST Cybersecurity and Privacy Reference Tool (CPRT) JSON export, retrieved
  2026-12-15 from
  <https://csrc.nist.gov/extensions/nudp/services/json/nudp/framework/version/CSF_2_0_0/export/json?element=all>, 753,380 bytes, SHA-256
  `de36759d2f3f70a0f28ab9a95505259e568467923295a13d510a068939773e5a`
- Build: `python3 -I scripts/build-nist-cprt-templates.py --only NISTCSF2` (deterministic;
  downloads the export, or reads `DIR/CSF_2_0_0.json` with `--src DIR`). Functions (`GV`) and
  categories (`GV.OC`) are groups, the 106 subcategories are controls (`GV.OC-01`) with the
  outcome as statement and the implementation examples as guidance. Elements withdrawn
  since CSF 1.1 (kept in CPRT for traceability) and the informative references are left
  out.
  The wording is unchanged.
- Licence: work of the U.S. Government, not subject to copyright protection in the United
  States (17 U.S.C. § 105); NIST content may be reused with attribution
  (<https://www.nist.gov/oism/copyrights>).
- Attribution: NIST Cybersecurity Framework (CSF) 2.0, National Institute of Standards and Technology, U.S. Department of
  Commerce; data from the NIST Cybersecurity and Privacy Reference Tool (CPRT).
