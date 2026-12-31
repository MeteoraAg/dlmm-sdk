use anchor_lang::prelude::*;

use crate::{
    dlmm::{accounts::BinArray, types::Bin},
    LBError, MAX_BIN_PER_ARRAY,
};

const BINS_PER_ARRAY: i32 = MAX_BIN_PER_ARRAY as i32;

impl BinArray {
    pub fn bin_id_to_bin_array_index(bin_id: i32) -> Result<i32> {
        Ok(bin_id.div_euclid(BINS_PER_ARRAY))
    }

    pub fn get_bin_array_lower_upper_bin_id(index: i32) -> Result<(i32, i32)> {
        let lower_bin_id = index
            .checked_mul(BINS_PER_ARRAY)
            .ok_or(LBError::MathOverflow)?;
        let upper_bin_id = lower_bin_id
            .checked_add(BINS_PER_ARRAY - 1)
            .ok_or(LBError::MathOverflow)?;
        Ok((lower_bin_id, upper_bin_id))
    }

    pub fn is_bin_id_within_range(&self, bin_id: i32) -> Result<()> {
        let (lower_bin_id, upper_bin_id) =
            Self::get_bin_array_lower_upper_bin_id(self.index as i32)?;
        require!(
            bin_id >= lower_bin_id && bin_id <= upper_bin_id,
            LBError::InvalidBinId
        );
        Ok(())
    }

    pub fn get_bin_index_in_array(&self, bin_id: i32) -> Result<usize> {
        self.is_bin_id_within_range(bin_id)?;
        Ok(bin_id.rem_euclid(BINS_PER_ARRAY) as usize)
    }

    pub fn get_bin(&self, bin_id: i32) -> Result<&Bin> {
        Ok(&self.bins[self.get_bin_index_in_array(bin_id)?])
    }
}
