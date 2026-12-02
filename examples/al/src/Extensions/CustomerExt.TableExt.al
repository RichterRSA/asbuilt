tableextension 71030 "Customer Parcel Ext" extends Customer
{
    fields
    {
        field(71000; "Parcel Notes"; Text[100]) { }
    }

    trigger OnDelete()
    var
        Parcel: Record Parcel;
    begin
        Parcel.SetRange("Customer No.", Rec."No.");
        Parcel.DeleteAll();
        Rec.Modify();
    end;
}
