# NIST SP 800-218 Secure Software Development Framework (SSDF) Version 1.1 – source and licence

- Publication: NIST Special Publication 800-218, Secure Software Development Framework (SSDF)
  Version 1.1: Recommendations for Mitigating the Risk of Software Vulnerabilities,
  February 2022, <https://doi.org/10.6028/NIST.SP.800-218>.
- Source: the NIST Cybersecurity and Privacy Reference Tool (CPRT) JSON export, retrieved
  2026-12-15 from
  <https://csrc.nist.gov/extensions/nudp/services/json/nudp/framework/version/SP_800_218_1_1_0/export/json?element=all>, 766,901 bytes, SHA-256
  `ac74d59adbef7696d57d64dbb7c27bc9ebfb17e78ca2302797d00d781c237658`
- Build: `python3 -I scripts/build-nist-cprt-templates.py --only NISTSSDF` (deterministic;
  downloads the export, or reads `DIR/SP_800_218_1_1_0.json` with `--src DIR`). Practice groups
  (`PO`) and practices (`PO.1`) are groups, the 42 tasks are controls (`PO.1.1`) with the task
  as statement and the notional implementation examples and the references to other
  documents (as listed by NIST: identifiers only) as guidance.
  The wording is unchanged.
- Licence: work of the U.S. Government, not subject to copyright protection in the United
  States (17 U.S.C. § 105); NIST content may be reused with attribution
  (<https://www.nist.gov/oism/copyrights>).
- Attribution: NIST SP 800-218 Secure Software Development Framework (SSDF) Version 1.1, National Institute of Standards and Technology, U.S. Department of
  Commerce; data from the NIST Cybersecurity and Privacy Reference Tool (CPRT).
