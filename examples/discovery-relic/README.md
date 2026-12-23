# Independent discovery contributor example

This test-only extension owns `example.relic.record@1` and independently
provides `rintawa.discovery.contributor@1`. It depends only on the generic
contract crate, not on Character, Atlas, or the observer implementation.
Its descriptor contributes `example.relic` to the joint inference schema;
its ordinary owner command creates the native item. Scene membership is
requested by the observer through the generic Scenes owner.
