# Independent discovery contributor example

This test-only extension owns `example.relic.record@1` and independently
provides `rintawa.discovery.contributor@1`. It depends only on the generic
contract crate, not on Character, Atlas, or the observer implementation.
Its descriptor contributes `example.relic` to the joint inference schema;
its ordinary owner command creates the native item. Scene membership is
requested by the observer through the generic Scenes owner.

The isolated browser fixture is built by
`scripts/build-discovery-fixture.py` using a compiled example component
and a stock artifact directory. It grants the observer only this owner's
`begin-ensure-discovered` operation; it does not alter production templates
or give the fixture direct foreign-storage access. The example exists to
verify the addition of a third kind without editing the stock observer.
