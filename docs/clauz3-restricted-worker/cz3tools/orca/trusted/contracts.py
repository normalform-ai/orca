"""Contracts over Orca orchestration mail."""

from cz3tools.orca.trusted.effects import send

from clauz3.spec import ContractSpec, contract, effect

Send = effect(send)


@contract(description="Orca messages are only of these types: {allowlist}.")
def only_types(allowlist: list[str]) -> ContractSpec:
    """Guarantee every Orca message has a type in ``allowlist``."""
    return Send.all(lambda e: e.msg_type in allowlist)


@contract(description="Orca messages go only to dispatch {dispatch_id}.")
def only_dispatch(dispatch_id: str) -> ContractSpec:
    """Guarantee every Orca message names exactly this dispatch."""
    return Send.all(lambda e: e.dispatch_id == dispatch_id)


@contract(description="At most {count} Orca messages are sent.")
def sends_at_most(count: int) -> ContractSpec:
    """Guarantee at most ``count`` Orca messages are sent."""
    return Send.count() <= count
