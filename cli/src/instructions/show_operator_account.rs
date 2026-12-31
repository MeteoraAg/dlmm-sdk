use crate::*;

#[derive(Debug, Parser)]
pub struct ShowOperatorAccountParams {
    /// Wallet whose operator account to show.
    pub whitelisted_signer: Pubkey,
}

pub async fn execute_show_operator_account<C: Deref<Target = impl Signer> + Clone>(
    params: ShowOperatorAccountParams,
    program: &Program<C>,
) -> Result<()> {
    let ShowOperatorAccountParams { whitelisted_signer } = params;

    let operator = derive_operator_pda(whitelisted_signer);
    let operator_state: Operator = program
        .rpc()
        .get_account_and_deserialize(&operator, |account| {
            pod_read_unaligned_skip_disc(&account.data)
        })
        .await
        .with_context(|| format!("cannot read operator account {operator}"))?;

    let permission = operator_state.permission;
    let names = OperatorPermission::value_variants()
        .iter()
        .filter(|variant| permission & variant.mask() != 0)
        .filter_map(|variant| variant.to_possible_value())
        .map(|value| value.get_name().to_owned())
        .collect::<Vec<_>>();

    println!("Operator account: {operator}");
    println!("Permissions: {}", names.join(", "));

    Ok(())
}
