use anchor_lang::prelude::*;
use ruint::aliases::U512;

use crate::{
    dlmm::accounts::BinArrayBitmapExtension, LBError, BIN_ARRAY_BITMAP_SIZE,
    EXTENSION_BINARRAY_BITMAP_SIZE,
};

const EXTENSION_SIZE: usize = EXTENSION_BINARRAY_BITMAP_SIZE as usize;

impl BinArrayBitmapExtension {
    /// The first and last bin array index the extension tracks.
    pub fn bitmap_range() -> (i32, i32) {
        let size = BIN_ARRAY_BITMAP_SIZE * (EXTENSION_SIZE as i32 + 1);
        (-size, size - 1)
    }

    pub fn next_bin_array_index_with_liquidity(
        &self,
        swap_for_y: bool,
        start_index: i32,
    ) -> Result<(i32, bool)> {
        let (min_bitmap_id, max_bitmap_id) = Self::bitmap_range();
        let (end_index, not_found) = match (start_index > 0, swap_for_y) {
            (true, true) => (BIN_ARRAY_BITMAP_SIZE, Some(BIN_ARRAY_BITMAP_SIZE - 1)),
            (true, false) => (max_bitmap_id, None),
            (false, true) => (min_bitmap_id, None),
            (false, false) => (-BIN_ARRAY_BITMAP_SIZE - 1, Some(-BIN_ARRAY_BITMAP_SIZE)),
        };

        match (self.iter_bitmap(start_index, end_index)?, not_found) {
            (Some(index), _) => Ok((index, true)),
            (None, Some(index)) => Ok((index, false)),
            (None, None) => Err(LBError::CannotFindNonZeroLiquidityBinArrayId.into()),
        }
    }

    fn get_bitmap_offset(bin_array_index: i32) -> usize {
        let offset = if bin_array_index > 0 {
            bin_array_index / BIN_ARRAY_BITMAP_SIZE - 1
        } else {
            -(bin_array_index + 1) / BIN_ARRAY_BITMAP_SIZE - 1
        };
        offset as usize
    }

    fn bin_array_offset_in_bitmap(bin_array_index: i32) -> usize {
        let index = if bin_array_index > 0 {
            bin_array_index
        } else {
            -(bin_array_index + 1)
        };
        (index % BIN_ARRAY_BITMAP_SIZE) as usize
    }

    fn to_bin_array_index(offset: usize, bit: usize, is_positive: bool) -> i32 {
        let index = (offset as i32 + 1) * BIN_ARRAY_BITMAP_SIZE + bit as i32;
        if is_positive {
            index
        } else {
            -index - 1
        }
    }

    /// The first index with liquidity from `start_index` to `end_index`, on the
    /// side of zero that `start_index` is on.
    fn iter_bitmap(&self, start_index: i32, end_index: i32) -> Result<Option<i32>> {
        let (min_bitmap_id, max_bitmap_id) = Self::bitmap_range();
        require!(
            (min_bitmap_id..=max_bitmap_id).contains(&start_index)
                && !(-BIN_ARRAY_BITMAP_SIZE..BIN_ARRAY_BITMAP_SIZE).contains(&start_index),
            LBError::InvalidStartBinIndex
        );

        let is_positive = start_index > 0;
        let bitmaps = if is_positive {
            &self.positive_bin_array_bitmap
        } else {
            &self.negative_bin_array_bitmap
        };
        let offset = Self::get_bitmap_offset(start_index);
        let bit = Self::bin_array_offset_in_bitmap(start_index);
        // Negative indexes are stored mirrored.
        let is_ascending = (start_index <= end_index) == is_positive;

        if start_index == end_index {
            let is_set = U512::from_limbs(bitmaps[offset]).bit(bit);
            return Ok(is_set.then_some(start_index));
        }

        let size = BIN_ARRAY_BITMAP_SIZE as usize;
        let found = if is_ascending {
            (offset..EXTENSION_SIZE).find_map(|i| {
                let skipped = if i == offset { bit } else { 0 };
                let bitmap = U512::from_limbs(bitmaps[i]) >> skipped;
                (bitmap != U512::ZERO).then(|| (i, skipped + bitmap.trailing_zeros()))
            })
        } else {
            (0..=offset).rev().find_map(|i| {
                let top = if i == offset { bit } else { size - 1 };
                let bitmap = U512::from_limbs(bitmaps[i]) << (size - 1 - top);
                (bitmap != U512::ZERO).then(|| (i, top - bitmap.leading_zeros()))
            })
        };

        Ok(found.map(|(i, bit)| Self::to_bin_array_index(i, bit, is_positive)))
    }
}
