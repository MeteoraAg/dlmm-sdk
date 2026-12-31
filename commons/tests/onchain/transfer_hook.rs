//! Swaps and deposits of mints with transfer hooks, with the accounts the crate
//! resolves.
use crate::common::*;

#[test]
fn swaps_mints_with_transfer_hooks() {
    for collect_fee_mode in [0, 1] {
        let env = &mut Env::new();
        let params = dlmm_commons::dlmm::types::CustomizableParams {
            collect_fee_mode,
            ..pool_params()
        };
        let lb_pair = env.create_pool([MintKind::TransferHook; 2], params);
        env.add_position(lb_pair, -35, 70, [100 * TOKENS, 100 * TOKENS]);
        env.warp(1);

        for swap_for_y in [true, false] {
            env.check_swap(Swap::exact_in(lb_pair, swap_for_y, 5 * TOKENS).with_host_fee());
            env.check_swap(Swap::exact_out(lb_pair, swap_for_y, 3 * TOKENS));
        }
    }
}
