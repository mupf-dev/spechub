# OWASP Top 10 for LLM Applications 2025 – source and licence

- Source: the English Markdown sources of the 2025 list in
  <https://github.com/OWASP/www-project-top-10-for-large-language-model-applications>, directory `2_0_vulns`, commit
  `99f4395589bdbd120ae961f9cd179e79d7f9b27f` (main, 2026-08-05; the list was released as
  „OWASP Top 10 for LLM Applications 2025“ on 2024-11-18), retrieved 2026-12-15 from
  `https://raw.githubusercontent.com/OWASP/www-project-top-10-for-large-language-model-applications/<commit>/2_0_vulns/<file>`
  - `LLM01_PromptInjection.md`: 10,555 bytes, SHA-256
    `0b6c84e994ed7e2813ae4d758259adcd6344c20f48b14a65fb1c59e61871a1b9`
  - `LLM02_SensitiveInformationDisclosure.md`: 6,759 bytes, SHA-256
    `bdfa1bcba7575ff7c1804c141cc7944c580cff5cae2e8d9a1bff2b39c40a60f6`
  - `LLM03_SupplyChain.md`: 14,191 bytes, SHA-256
    `c6290f02114ad9bbf8bd9651840c91fcb06cfaa6be1b5dfc3b14b9e13e76e697`
  - `LLM04_DataModelPoisoning.md`: 7,761 bytes, SHA-256
    `3ac96988fe816e866172d4d09d7c6ec34c46e983a5d06e8813979788551c502e`
  - `LLM05_ImproperOutputHandling.md`: 6,848 bytes, SHA-256
    `fd0c4c63ede6584813884baaa571b3e22ea4111a7612e0507505ea7b43b2c519`
  - `LLM06_ExcessiveAgency.md`: 9,421 bytes, SHA-256
    `e96b52b5f47b4d3443f0226498f6764d8701be9ed9984625bf63b6c43b7b96a5`
  - `LLM07_SystemPromptLeakage.md`: 6,992 bytes, SHA-256
    `ea4005836b04fa40b3bb552a789a7afe35a155375f819a5796d9cce8b78ceeb7`
  - `LLM08_VectorAndEmbeddingWeaknesses.md`: 7,141 bytes, SHA-256
    `be1bf57ee64f56e731e6ec2ca37c8cd21978da1f22378992712bf9e9f847e016`
  - `LLM09_Misinformation.md`: 8,280 bytes, SHA-256
    `546fdec266aa18ed9d269af4a059ebf32408b9500a98f1cc1b072b2805339a87`
  - `LLM10_UnboundedConsumption.md`: 9,930 bytes, SHA-256
    `25f5e3b9c5308c57294c7a1dbea0167065845b32487a811eb87012422a103361`
- Build: `python3 -I scripts/build-owasp-templates.py --only OWASPLLM10` (deterministic;
  downloads the files, or reads them from `--src DIR`). One group, one control per risk
  (`LLM01`, label `LLM01:2025`) with the section „Description“ as statement and the other
  sections (common examples, prevention and mitigation strategies, example attack scenarios,
  reference links, related frameworks) as guidance. The Markdown is unchanged apart from
  the heading of the risk (it becomes the control title) and trailing whitespace; the preface
  and translations are not included.
- Licence: Creative Commons Attribution-ShareAlike 4.0 International (CC BY-SA 4.0),
  <https://creativecommons.org/licenses/by-sa/4.0/> (`LICENSE.md` of the repository).
- Attribution: OWASP Top 10 for LLM Applications 2025 by the OWASP Foundation (OWASP GenAI
  Security Project), <https://genai.owasp.org/llm-top-10/>, licensed under CC BY-SA 4.0.
  Changes: converted to OSCAL (structure only). Under the share-alike term this template and
  catalogs derived from it may only be redistributed under CC BY-SA 4.0; this applies to the
  catalog content, not to SpecHub's code (ADR-19).
