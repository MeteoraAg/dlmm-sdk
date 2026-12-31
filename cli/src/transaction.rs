use crate::*;
use solana_signature::Signature;
use std::sync::Arc;

/// How a transaction is sent.
#[derive(Clone, Copy)]
pub struct TransactionConfig {
    pub rpc: RpcSendTransactionConfig,
    /// Compute unit price in micro-lamports.
    pub priority_fee: u64,
}

pub trait SendTransaction {
    /// Sends the transaction, with the priority fee when there is one.
    async fn send_transaction(self, config: TransactionConfig) -> Result<Signature, ClientError>;
}

impl<C: Deref<Target = impl Signer> + Clone> SendTransaction
    for RequestBuilder<'_, C, Arc<dyn ThreadSafeSigner>>
{
    async fn send_transaction(self, config: TransactionConfig) -> Result<Signature, ClientError> {
        let builder = if config.priority_fee > 0 {
            self.instruction(ComputeBudgetInstruction::set_compute_unit_price(
                config.priority_fee,
            ))
        } else {
            self
        };

        builder.send_with_spinner_and_config(config.rpc).await
    }
}
